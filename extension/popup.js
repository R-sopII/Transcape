import { importBackgroundImage } from "./lib/image-import.js";
import { DEFAULT_BACKGROUND_SETTINGS } from "./lib/background-settings.js";
import { resolveBaseColor } from "./lib/appearance.js";
import { CHANNEL } from "./lib/protocol.js";
import { createThrottledSender } from "./lib/throttled-sender.js";

const byId = (id) => document.getElementById(id);
const currentRange = byId("current-range");
const defaultRange = byId("default-range");
const saveButton = byId("save-default");
let tabId = null;
let savedDefault = 100;
let savingDefault = false;
let editRevision = 0;
let savedBackground = null;
let savingBackground = false;
let backgroundSettings = DEFAULT_BACKGROUND_SETTINGS;
let backgroundSettingsReady = false;
let settingsRevision = 0;
const fileInput = byId("background-file");
const systemScheme = matchMedia("(prefers-color-scheme: dark)");
let savedTheme = "system";
let matchedProfile = null;

function showStatus(message, tone = "") {
  byId("status").textContent = message;
  byId("status").dataset.tone = tone;
}

function renderRange(range, value, outputId) {
  range.value = String(value);
  range.style.setProperty("--progress", `${value}%`);
  byId(outputId).value = `${value}%`;
}

function renderCurrent(value) {
  renderRange(currentRange, value, "current-value");
  byId("low-opacity").hidden = value >= 20 || byId("current-controls").disabled;
}

function renderProfile(profile) {
  matchedProfile = profile;
  byId("current-help").textContent = profile ? "临时调整刷新时保留；离开该配置或关闭标签页后清除。" : "刷新或在本标签页跳转时保留，关闭后清除。";
  byId("profile-notice").hidden = !profile;
  byId("profile-notice").textContent = profile ? "已匹配网址配置「" + (profile.name || profile.url) + "」。当前滑块仅临时调整；下方背景为全局设置，不会覆盖此网址配置。修改长期设置请点顶部“配置”。" : "";
  byId("background-title").textContent = profile ? "本地背景 · 全局" : "本地背景";
}

function updateSaveButton() {
  saveButton.disabled = savingDefault || defaultRange.disabled || Number(defaultRange.value) === savedDefault;
}

async function request(type, extra = {}) {
  const response = await chrome.runtime.sendMessage({ channel: CHANNEL, type, ...extra });
  if (!response?.ok) throw new Error(response?.error?.message ?? "连接扩展后台失败，请重新打开面板。");
  return response.state;
}

const sender = createThrottledSender({
  send: (opacity) => request("SET_OPACITY", { tabId, opacity }),
  onSuccess: (state) => {
    renderCurrent(state.opacity);
    renderProfile(state.matchedProfile);
    showStatus(`已应用 ${state.opacity}%，只影响当前标签页。`, "success");
  },
  onError: (error) => {
    showStatus(error.message, "error");
    // Read back the actual applied/saved value instead of displaying false success.
    const errorRevision = editRevision;
    request("GET_STATE", { tabId }).then((state) => {
      if (editRevision === errorRevision) { renderCurrent(state.opacity); renderProfile(state.matchedProfile); }
    }).catch(() => {});
  },
});

currentRange.addEventListener("input", () => {
  editRevision++;
  renderCurrent(Number(currentRange.value));
  showStatus("正在应用…");
  sender.schedule(Number(currentRange.value));
});
currentRange.addEventListener("change", () => sender.flush());
byId("reset-current").addEventListener("click", () => {
  editRevision++;
  renderCurrent(100);
  showStatus("正在恢复…");
  sender.schedule(100);
  sender.flush();
});
window.addEventListener("pagehide", () => sender.flush());

defaultRange.addEventListener("input", () => {
  renderRange(defaultRange, Number(defaultRange.value), "default-value");
  updateSaveButton();
});
saveButton.addEventListener("click", async () => {
  const opacity = Number(defaultRange.value);
  savingDefault = true;
  defaultRange.disabled = true;
  saveButton.textContent = "保存中…";
  updateSaveButton();
  try {
    const state = await request("SET_DEFAULT", { opacity });
    savedDefault = state.defaultOpacity;
    renderRange(defaultRange, savedDefault, "default-value");
    showStatus(`新标签页默认值已保存为 ${savedDefault}%，已有页面不变。`, "success");
  } catch (error) {
    showStatus(error.message, "error");
  } finally {
    savingDefault = false;
    defaultRange.disabled = false;
    saveButton.textContent = "保存默认值";
    updateSaveButton();
  }
});

function updateBackgroundButtons() {
  const busy = savingBackground || !backgroundSettingsReady;
  fileInput.disabled = busy;
  byId("open-configuration").disabled = savingBackground;
  byId("base-mode").disabled = busy;
  byId("image-enabled").disabled = busy || !savedBackground;
  byId("background-color").disabled = busy || backgroundSettings.baseMode !== "custom";
  byId("image-opacity").disabled = busy || !savedBackground || !backgroundSettings.imageEnabled;
  byId("upload-background").disabled = busy;
  byId("clear-background").disabled = busy || !savedBackground;
  byId("upload-background").textContent = savingBackground ? "处理中…" : savedBackground ? "更换图片" : "上传图片";
}

function renderBackgroundSettings(settings) {
  backgroundSettings = settings;
  byId("image-enabled").checked = settings.imageEnabled;
  byId("base-system").checked = settings.baseMode === "system";
  byId("base-custom").checked = settings.baseMode === "custom";
  byId("background-image").hidden = !savedBackground || !settings.imageEnabled;
  byId("background-image").style.opacity = String(settings.imageOpacity / 100);
  byId("background-empty").hidden = Boolean(savedBackground) && settings.imageEnabled;
  byId("background-empty").textContent = savedBackground ? "图片已隐藏，当前仅显示底色" : "用自己的图片，铺在网页内容下方";
  renderBasePreview();
  byId("background-color").value = settings.color;
  byId("color-value").value = settings.color.toUpperCase();
  renderRange(byId("image-opacity"), settings.imageOpacity, "image-opacity-value");
  updateBackgroundButtons();
}

function renderBasePreview() {
  const color = resolveBaseColor(backgroundSettings, systemScheme.matches);
  byId("background-preview").style.backgroundColor = color;
  byId("base-preview").style.backgroundColor = color;
  byId("base-preview").setAttribute("aria-label", "当前底色预览 " + color.toUpperCase());
  byId("base-help").textContent = backgroundSettings.baseMode === "system"
    ? "当前跟随系统：" + (systemScheme.matches ? "深色" : "浅色") + " · " + color.toUpperCase()
    : "自选底色已固定，不随系统主题变化。";
}
systemScheme.addEventListener("change", renderBasePreview);

// These are navigation tabs, not mutually exclusive background modes.
function selectBackgroundPage(name, focus = false) {
  for (const page of ["image", "base"]) {
    const selected = page === name;
    const tab = byId("tab-" + page);
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    byId(page + "-settings").hidden = !selected;
    if (selected && focus) tab.focus();
  }
}
for (const page of ["image", "base"]) {
  const tab = byId("tab-" + page);
  tab.addEventListener("click", () => selectBackgroundPage(page));
  tab.addEventListener("keydown", (event) => {
    const target = event.key === "Home" ? "image" : event.key === "End" ? "base" :
      ["ArrowLeft", "ArrowRight"].includes(event.key) ? (page === "image" ? "base" : "image") : null;
    if (target) { event.preventDefault(); selectBackgroundPage(target, true); }
  });
}

function renderTheme(theme) {
  document.documentElement.dataset.theme = theme;
  byId("popup-theme").value = theme;
}
byId("popup-theme").addEventListener("change", async (event) => {
  const theme = event.target.value;
  renderTheme(theme);
  byId("popup-theme").disabled = true;
  try {
    const state = await request("SET_THEME", { theme });
    savedTheme = state.popupTheme;
    renderTheme(savedTheme);
    showStatus("插件页主题已保存，仅影响插件面板。", "success");
  } catch (error) {
    renderTheme(savedTheme);
    showStatus(error.message, "error");
  } finally { byId("popup-theme").disabled = false; }
});
async function initializeTheme() {
  try {
    const state = await request("GET_THEME");
    savedTheme = state.popupTheme;
    renderTheme(savedTheme);
    byId("popup-theme").disabled = false;
  } catch (error) { showStatus(error.message, "error"); }
}

function renderBackground(image, settings) {
  savedBackground = image;
  const preview = byId("background-image");
  if (image) preview.src = image.dataUrl;
  else preview.removeAttribute("src");
  byId("background-info").textContent = image
    ? image.name + " · " + image.width + " × " + image.height + " · " + Math.max(1, Math.round(image.bytes / 1024)) + " KB"
    : "尚未设置背景图";
  renderBackgroundSettings(settings);
}

function backgroundResult(state, cleared = false) {
  const message = matchedProfile ? (cleared ? "全局背景图已清除；当前网址的专属配置保持不变。" : "全局背景图已保存；当前网址继续使用专属配置。") :
    cleared ? "背景图已从本机清除，底色与网页不透明度保持不变。" : "背景图已保存在本机；调低网页不透明度即可看到。";
  showStatus(state.skippedTabs ? message + " 部分页面需刷新或授权后生效。" : message, "success");
}

const settingsSender = createThrottledSender({
  send: async (value) => {
    try {
      return { state: await request("SET_BACKGROUND_SETTINGS", { settings: value.settings }), revision: value.revision };
    } catch (error) {
      error.backgroundRevision = value.revision;
      throw error;
    }
  },
  onSuccess: ({ state, revision }) => {
    if (revision !== settingsRevision || savingBackground) return;
    renderBackgroundSettings(state.backgroundSettings);
    const message = matchedProfile ? "全局背景已保存；当前网址继续使用其专属配置。" : "背景设置已保存。";
    showStatus(message + (state.skippedTabs ? " 部分页面需刷新或授权后生效。" : " 未单独配置的网页共用，各页不透明度保持不变。"), "success");
  },
  onError: (error) => {
    if (error.backgroundRevision !== settingsRevision || savingBackground) return;
    showStatus(error.message, "error");
    const revision = settingsRevision;
    request("GET_BACKGROUND").then((state) => {
      if (revision === settingsRevision && !savingBackground) renderBackground(state.backgroundImage, state.backgroundSettings);
    }).catch(() => {});
  },
});

function changeBackgroundSettings(patch, flush = false) {
  const settings = { ...backgroundSettings, ...patch };
  renderBackgroundSettings(settings);
  showStatus("正在保存背景设置…");
  settingsSender.schedule({ settings, revision: ++settingsRevision });
  if (flush) settingsSender.flush();
}

for (const baseMode of ["system", "custom"]) {
  byId("base-" + baseMode).addEventListener("change", (event) => {
    if (event.target.checked) changeBackgroundSettings({ baseMode }, true);
  });
}
byId("image-enabled").addEventListener("change", (event) => {
  changeBackgroundSettings({ imageEnabled: event.target.checked }, true);
});
byId("image-opacity").addEventListener("input", (event) => {
  changeBackgroundSettings({ imageOpacity: Number(event.target.value) });
});
byId("image-opacity").addEventListener("change", () => settingsSender.flush());
byId("background-color").addEventListener("input", (event) => changeBackgroundSettings({ color: event.target.value }));
byId("background-color").addEventListener("change", () => settingsSender.flush());
window.addEventListener("pagehide", () => settingsSender.flush());

byId("open-configuration").addEventListener("click", async () => {
  sender.flush(); settingsSender.flush();
  byId("open-configuration").disabled = true;
  try {
    const url = chrome.runtime.getURL("profiles.html") + (Number.isSafeInteger(tabId) ? "?tabId=" + tabId : "");
    await chrome.tabs.create({ url });
  } catch { showStatus("无法打开配置页，请稍后重试。", "error"); }
  finally { byId("open-configuration").disabled = false; }
});

function beginImageOperation(message) {
  // Send the final slider/color change before an upload or deletion can overtake it.
  settingsSender.flush();
  settingsRevision++;
  savingBackground = true;
  updateBackgroundButtons();
  showStatus(message);
}

byId("upload-background").addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", async () => {
  const file = fileInput.files?.[0];
  fileInput.value = "";
  if (!file) return;
  beginImageOperation("正在本机处理并保存图片，请先不要关闭面板…");
  try {
    const image = await importBackgroundImage(file);
    const state = await request("SET_BACKGROUND", { backgroundImage: image });
    renderBackground(image, state.backgroundSettings);
    backgroundResult(state);
  } catch (error) {
    showStatus(error.message || "保存背景图失败，请重试。", "error");
  } finally {
    savingBackground = false;
    updateBackgroundButtons();
  }
});
byId("clear-background").addEventListener("click", async () => {
  beginImageOperation("正在清除本地背景图…");
  try {
    const state = await request("CLEAR_BACKGROUND");
    renderBackground(null, state.backgroundSettings);
    backgroundResult(state, true);
  } catch (error) {
    showStatus(error.message || "清除背景图失败，请重试。", "error");
  } finally {
    savingBackground = false;
    updateBackgroundButtons();
  }
});

async function initialize() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    tabId = tab?.id ?? null;
    byId("open-configuration").disabled = false;
    const [state, background] = await Promise.all([
      request("GET_STATE", { tabId }), request("GET_BACKGROUND"),
    ]);
    savedDefault = state.defaultOpacity;
    byId("current-controls").disabled = !state.supported;
    renderCurrent(state.opacity);
    renderProfile(state.matchedProfile);
    renderRange(defaultRange, savedDefault, "default-value");
    defaultRange.disabled = false;
    updateSaveButton();
    backgroundSettingsReady = true;
    renderBackground(background.backgroundImage, background.backgroundSettings);
    byId("unsupported").hidden = state.supported;
    byId("unsupported").textContent = state.reason;
    showStatus(state.supported ? "设置已就绪。拖动滑块，即时调整。" : "当前页面不可调整，仍可设置默认值和本地背景。");
  } catch (error) {
    showStatus(error.message || "读取失败，请重新打开面板。", "error");
  }
}

initializeTheme();
initialize();
