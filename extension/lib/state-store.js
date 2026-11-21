import {
  AppError, DEFAULT_KEY, INITIAL_OPACITY, TAB_KEY_PREFIX, isValidTabId, validateOpacity,
} from "./protocol.js";

import { BACKGROUND_KEY, validateBackgroundImage } from "./background-image.js";
import { BACKGROUND_SETTINGS_KEY, DEFAULT_BACKGROUND_SETTINGS, patchBackgroundSettings, readBackgroundSettings } from "./background-settings.js";

import { POPUP_THEME_KEY, DEFAULT_POPUP_THEME, validatePopupTheme } from "./appearance.js";

import {
  PROFILES_KEY, PROFILE_TAB_PREFIX, MAX_PROFILES, decodeProfileCatalog, encodeProfileCatalog,
  matchProfile, profileKey, validateProfileDraft, validateProfileId, validProfileTab, snapshotProfileImage,
} from "./url-profiles.js";

function storedOpacity(value) {
  try { return validateOpacity(value); } catch { return INITIAL_OPACITY; }
}

export function createStateStore({ local, session }) {
  let defaultOpacity = INITIAL_OPACITY;
  let backgroundImage = null;
  let backgroundSettings = DEFAULT_BACKGROUND_SETTINGS;
  let popupTheme = DEFAULT_POPUP_THEME;
  const tabs = new Map();
  let profiles = [];
  const profileTabs = new Map();

  async function storageCall(operation) {
    try { return await operation(); }
    catch { throw new AppError("STORAGE_FAILED", "无法保存设置，请检查浏览器存储空间后重试。"); }
  }

  function tabKey(tabId) {
    if (!isValidTabId(tabId)) throw new AppError("INVALID_TAB", "当前标签页无效或已关闭。");
    return `${TAB_KEY_PREFIX}${tabId}`;
  }

  async function setTab(tabId, opacity) {
    const key = tabKey(tabId);
    validateOpacity(opacity);
    await storageCall(() => session.set({ [key]: opacity }));
    tabs.set(tabId, opacity);
    return opacity;
  }

  return {
    async load() {
      const [preferences, snapshots] = await storageCall(() => Promise.all([
        local.get([DEFAULT_KEY, BACKGROUND_KEY, BACKGROUND_SETTINGS_KEY, POPUP_THEME_KEY, PROFILES_KEY]), session.get(null),
      ]));
      defaultOpacity = storedOpacity(preferences[DEFAULT_KEY]);
      try { backgroundImage = validateBackgroundImage(preferences[BACKGROUND_KEY]); }
      catch { backgroundImage = null; }
      try { backgroundSettings = readBackgroundSettings(preferences[BACKGROUND_SETTINGS_KEY], Boolean(backgroundImage)); }
      catch { backgroundSettings = DEFAULT_BACKGROUND_SETTINGS; }
      try { popupTheme = validatePopupTheme(preferences[POPUP_THEME_KEY] ?? DEFAULT_POPUP_THEME); }
      catch { popupTheme = DEFAULT_POPUP_THEME; }
      profiles = decodeProfileCatalog(preferences[PROFILES_KEY]);
      profileTabs.clear();
      for (const [key, value] of Object.entries(snapshots)) {
        if (!/^profileTab:\d+$/.test(key) || !validProfileTab(value)) continue;
        const id = Number(key.slice(PROFILE_TAB_PREFIX.length));
        if (isValidTabId(id)) profileTabs.set(id, Object.freeze(value));
      }
      tabs.clear();
      for (const [key, value] of Object.entries(snapshots)) {
        if (!/^tab:\d+$/.test(key)) continue;
        const tabId = Number(key.slice(TAB_KEY_PREFIX.length));
        if (isValidTabId(tabId)) tabs.set(tabId, storedOpacity(value));
      }
    },
    getDefault() { return defaultOpacity; },
    getProfiles() { return profiles.slice(); },
    getProfile(id) {
      validateProfileId(id);
      const profile = profiles.find(item => item.id === id);
      if (!profile) throw new AppError("PROFILE_NOT_FOUND", "该网址配置已被删除，请刷新配置列表。");
      return profile;
    },
    async saveProfile(value) {
      const draft = validateProfileDraft(value);
      const previous = draft.id ? this.getProfile(draft.id) : profiles.find(item => profileKey(item) === profileKey(draft));
      if (profiles.some(item => profileKey(item) === profileKey(draft) && item.id !== previous?.id)) {
        throw new AppError("PROFILE_EXISTS", "该网址已有另一份配置，请先编辑或删除已有配置。");
      }
      if (!previous && profiles.length >= MAX_PROFILES) throw new AppError("PROFILE_LIMIT", "最多保存 100 份网址配置，请先删除不再使用的配置。");
      const backgroundImage = await snapshotProfileImage(draft.backgroundImage);
      const profile = Object.freeze({ ...draft, id: previous?.id ?? crypto.randomUUID(), revision: previous?.revision === Number.MAX_SAFE_INTEGER ? 1 : (previous?.revision ?? 0) + 1, backgroundImage });
      const next = previous ? profiles.map(item => item.id === previous.id ? profile : item) : [...profiles, profile];
      await storageCall(() => local.set({ [PROFILES_KEY]: encodeProfileCatalog(next) }));
      profiles = next;
      return profile;
    },
    async deleteProfile(id) {
      this.getProfile(id);
      const next = profiles.filter(item => item.id !== id);
      await storageCall(() => local.set({ [PROFILES_KEY]: encodeProfileCatalog(next) }));
      profiles = next;
    },
    async resolvePage(tabId, url) {
      const fallback = await this.ensureTab(tabId);
      const profile = matchProfile(profiles, url);
      const previous = profileTabs.get(tabId);
      if (!profile) {
        if (previous) {
          await storageCall(() => session.remove(PROFILE_TAB_PREFIX + tabId));
          profileTabs.delete(tabId);
        }
        return { opacity: fallback, profile: null, backgroundImage, backgroundSettings };
      }
      let context = previous;
      if (!context || context.profileId !== profile.id || context.revision !== profile.revision) {
        context = Object.freeze({ profileId: profile.id, revision: profile.revision, opacity: null });
        await storageCall(() => session.set({ [PROFILE_TAB_PREFIX + tabId]: context }));
        profileTabs.set(tabId, context);
      }
      return { opacity: context.opacity ?? profile.opacity, profile, backgroundImage: profile.backgroundImage, backgroundSettings: profile.backgroundSettings };
    },
    async setPageOpacity(tabId, url, opacity) {
      validateOpacity(opacity);
      const page = await this.resolvePage(tabId, url);
      if (!page.profile) return this.setTab(tabId, opacity);
      const context = Object.freeze({ profileId: page.profile.id, revision: page.profile.revision, opacity });
      await storageCall(() => session.set({ [PROFILE_TAB_PREFIX + tabId]: context }));
      profileTabs.set(tabId, context);
      return opacity;
    },
    getBackground() { return backgroundImage; },
    getBackgroundSettings() { return backgroundSettings; },
    getPopupTheme() { return popupTheme; },
    async setPopupTheme(value) {
      const theme = validatePopupTheme(value);
      await storageCall(() => local.set({ [POPUP_THEME_KEY]: theme }));
      popupTheme = theme;
      return theme;
    },
    async setBackgroundSettings(patch) {
      const settings = patchBackgroundSettings(backgroundSettings, patch);
      await storageCall(() => local.set({ [BACKGROUND_SETTINGS_KEY]: settings }));
      backgroundSettings = settings;
      return settings;
    },
    async setBackground(value) {
      const image = value === null ? null : validateBackgroundImage(value);
      const settings = image ? patchBackgroundSettings(backgroundSettings, { imageEnabled: true }) : backgroundSettings;
      if (image) await storageCall(() => local.set({ [BACKGROUND_KEY]: image, [BACKGROUND_SETTINGS_KEY]: settings }));
      else await storageCall(() => local.remove(BACKGROUND_KEY));
      backgroundImage = image;
      backgroundSettings = settings;
      return image;
    },
    getTab(tabId) { return tabs.get(tabId); },
    async ensureTab(tabId) {
      tabKey(tabId);
      return tabs.has(tabId) ? tabs.get(tabId) : setTab(tabId, defaultOpacity);
    },
    setTab,
    async setDefault(opacity) {
      validateOpacity(opacity);
      await storageCall(() => local.set({ [DEFAULT_KEY]: opacity }));
      defaultOpacity = opacity;
      return opacity;
    },
    async removeTab(tabId) {
      const key = tabKey(tabId);
      await storageCall(() => session.remove([key, PROFILE_TAB_PREFIX + tabId]));
      tabs.delete(tabId);
      profileTabs.delete(tabId);
    },
    async replaceTab(addedTabId, removedTabId) {
      const opacity = tabs.get(removedTabId) ?? defaultOpacity;
      await setTab(addedTabId, opacity);
      const context = profileTabs.get(removedTabId);
      if (context) {
        await storageCall(() => session.set({ [PROFILE_TAB_PREFIX + addedTabId]: context }));
        profileTabs.set(addedTabId, context);
      }
      await this.removeTab(removedTabId);
      return opacity;
    },
    async prune(liveTabIds) {
      const live = new Set(liveTabIds);
      const stale = [...new Set([...tabs.keys(), ...profileTabs.keys()])].filter((tabId) => !live.has(tabId));
      if (!stale.length) return;
      await storageCall(() => session.remove(stale.flatMap(id => [tabKey(id), PROFILE_TAB_PREFIX + id])));
      for (const tabId of stale) { tabs.delete(tabId); profileTabs.delete(tabId); }
    },
  };
}

export function createSerialQueue() {
  let tail = Promise.resolve();
  return {
    run(operation) {
      const result = tail.then(operation);
      // A failed operation must not poison later user requests.
      tail = result.catch(() => {});
      return result;
    },
  };
}