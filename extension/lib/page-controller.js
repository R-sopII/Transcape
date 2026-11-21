import { AppError, CHANNEL, isValidTabId, pageSupport, validateOpacity } from "./protocol.js";
import { backgroundSummary } from "./background-image.js";
import { profileSummary, normalizeProfileUrl } from "./url-profiles.js";

export function createPageController({ tabs, pages, store }) {
  async function getTab(tabId) {
    if (!isValidTabId(tabId)) throw new AppError("INVALID_TAB", "当前标签页无效或已关闭。");
    try { return await tabs.get(tabId); }
    catch { throw new AppError("TAB_CLOSED", "此标签页已关闭，请重新打开扩展面板或选择其他来源网页。"); }
  }

  async function supportedPage(tab) {
    const support = pageSupport(tab.url);
    if (!support.supported) return support;
    try {
      const status = await pages.inspect(tab.id);
      return status.supported
        ? { supported: true, reason: "" }
        : { supported: false, reason: "此页面不是普通 HTML 网页，暂不支持 PDF 或浏览器内置阅读器。" };
    } catch {
      return { supported: false, reason: "无法访问此页面。请允许扩展访问此网站，或刷新后重试。" };
    }
  }

  function state(tabId, page, support) {
    return { tabId, opacity: page.opacity, defaultOpacity: store.getDefault(),
      backgroundImage: backgroundSummary(store.getBackground()), backgroundSettings: store.getBackgroundSettings(),
      matchedProfile: profileSummary(page.profile), ...support };
  }
  function apply(tab, page) {
    return pages.apply(tab.id, page.opacity, page.backgroundImage, page.backgroundSettings, tab.url);
  }
  function defaultDraft() {
    return { name: "", scope: "page", url: "", opacity: store.getDefault(),
      backgroundImage: store.getBackground(), backgroundSettings: store.getBackgroundSettings() };
  }

  return {
    async initialize() {
      await store.load();
      const openTabs = await tabs.query({});
      await store.prune(openTabs.map(tab => tab.id));
      for (const tab of openTabs) if (isValidTabId(tab.id)) await store.ensureTab(tab.id);
    },
    async getState(tabId) {
      if (!isValidTabId(tabId)) {
        return state(null, { opacity: store.getDefault(), profile: null }, { supported: false, reason: "没有可调整的当前标签页。" });
      }
      const tab = await getTab(tabId);
      const page = await store.resolvePage(tabId, tab.url);
      let support = await supportedPage(tab);
      if (support.supported) {
        try { await apply(tab, page); }
        catch { support = { supported: false, reason: "无法应用到此页面，请检查网站访问权限，或等待加载完成后重试。" }; }
      }
      return state(tabId, page, support);
    },
    async setOpacity(tabId, opacity) {
      validateOpacity(opacity);
      const tab = await getTab(tabId);
      const previous = await store.resolvePage(tabId, tab.url);
      const support = await supportedPage(tab);
      if (!support.supported) throw new AppError("UNSUPPORTED_PAGE", support.reason);
      await apply(tab, { ...previous, opacity });
      try { await store.setPageOpacity(tabId, tab.url, opacity); }
      catch (error) {
        try { await apply(tab, previous); } catch { /* navigation may have won */ }
        throw error;
      }
      return state(tabId, { ...previous, opacity }, support);
    },
    async setDefault(opacity) {
      await store.setDefault(validateOpacity(opacity));
      return { defaultOpacity: store.getDefault() };
    },
    async applyBackgroundToOpenTabs() {
      let updatedTabs = 0, skippedTabs = 0;
      const openTabs = await tabs.query({});
      for (const tab of openTabs) {
        if (!isValidTabId(tab.id) || !pageSupport(tab.url).supported) continue;
        try { await apply(tab, await store.resolvePage(tab.id, tab.url)); updatedTabs++; }
        catch { skippedTabs++; /* retry when this page is ready */ }
      }
      return { backgroundImage: backgroundSummary(store.getBackground()), backgroundSettings: store.getBackgroundSettings(), updatedTabs, skippedTabs };
    },
    async setBackground(image) {
      await store.setBackground(image);
      return this.applyBackgroundToOpenTabs();
    },
    async setBackgroundSettings(settings) {
      await store.setBackgroundSettings(settings);
      return this.applyBackgroundToOpenTabs();
    },
    async pageReady(tabId) {
      const tab = await getTab(tabId);
      // Reconcile even on protected destinations so an old temporary override cannot linger.
      const page = await store.resolvePage(tabId, tab.url);
      if (!pageSupport(tab.url).supported) return;
      const status = await pages.inspect(tabId);
      if (status.supported) await apply(tab, page);
    },
    async created(tab) { await store.ensureTab(tab.id); },
    async removed(tabId) { await store.removeTab(tabId); },
    async replaced(addedTabId, removedTabId) {
      await store.replaceTab(addedTabId, removedTabId);
      try { await this.pageReady(addedTabId); } catch { /* may still be loading */ }
    },
    async initializeExistingPages() {
      const openTabs = await tabs.query({});
      for (const tab of openTabs) {
        if (!isValidTabId(tab.id) || !pageSupport(tab.url).supported) continue;
        try { await this.pageReady(tab.id); } catch { /* protected / closing */ }
      }
    },
    async importProfileSource(tabId) {
      const tab = await getTab(tabId);
      const support = await supportedPage(tab);
      if (!support.supported) throw new AppError("UNSUPPORTED_PAGE", support.reason);
      const page = await store.resolvePage(tabId, tab.url);
      return { profile: { name: page.profile?.name ?? "", scope: "page", url: normalizeProfileUrl(tab.url),
        opacity: page.opacity, backgroundImage: page.backgroundImage, backgroundSettings: page.backgroundSettings } };
    },
    async saveProfile(value) {
      const profile = await store.saveProfile(value);
      const result = await this.applyBackgroundToOpenTabs();
      return { ...result, profile, profiles: store.getProfiles().map(profileSummary) };
    },
    async deleteProfile(id) {
      await store.deleteProfile(id);
      return { ...await this.applyBackgroundToOpenTabs(), profiles: store.getProfiles().map(profileSummary) };
    },
    async dispatch(message) {
      if (message.channel !== CHANNEL) throw new AppError("INVALID_MESSAGE", "无效的扩展请求。");
      switch (message.type) {
        case "GET_STATE": return this.getState(message.tabId);
        case "SET_OPACITY": return this.setOpacity(message.tabId, message.opacity);
        case "SET_DEFAULT": return this.setDefault(message.opacity);
        case "GET_THEME": return { popupTheme: store.getPopupTheme() };
        case "SET_THEME": return { popupTheme: await store.setPopupTheme(message.theme) };
        case "GET_BACKGROUND": return { backgroundImage: store.getBackground(), backgroundSettings: store.getBackgroundSettings() };
        case "SET_BACKGROUND": return this.setBackground(message.backgroundImage);
        case "CLEAR_BACKGROUND": return this.setBackground(null);
        case "SET_BACKGROUND_SETTINGS": return this.setBackgroundSettings(message.settings);
        case "GET_PROFILES": return { profiles: store.getProfiles().map(profileSummary) };
        case "GET_PROFILE": return { profile: store.getProfile(message.id) };
        case "GET_PROFILE_DEFAULTS": return { profile: defaultDraft() };
        case "GET_IMPORT_TABS": return { tabs: (await tabs.query({})).filter(tab => isValidTabId(tab.id) && pageSupport(tab.url).supported).map(tab => ({ id: tab.id, url: tab.url })) };
        case "IMPORT_PROFILE_SOURCE": return this.importProfileSource(message.tabId);
        case "SAVE_PROFILE": return this.saveProfile(message.profile);
        case "DELETE_PROFILE": return this.deleteProfile(message.id);
        default: throw new AppError("INVALID_MESSAGE", "未知的扩展操作。");
      }
    },
  };
}
