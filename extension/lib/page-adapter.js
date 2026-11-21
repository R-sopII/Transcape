import { AppError, CHANNEL, styleFor } from "./protocol.js";

import { DEFAULT_BACKGROUND_SETTINGS } from "./background-settings.js";

export function createChromePages(chrome) {
  const { css, legacyCss } = styleFor(chrome.runtime.id);

  async function send(tabId, type, extra = {}) {
    const response = await chrome.tabs.sendMessage(tabId, { channel: CHANNEL, type, ...extra }, { frameId: 0 });
    if (!response?.ok) throw new Error("Page bridge unavailable");
    return response;
  }

  async function inspect(tabId) {
    try { return await send(tabId, "PAGE_STATUS"); }
    catch {
      await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ["content.js"] });
      return send(tabId, "PAGE_STATUS");
    }
  }

  return {
    inspect,
    async apply(tabId, opacity, backgroundImage = null, backgroundSettings = DEFAULT_BACKGROUND_SETTINGS, expectedUrl = null) {
      try {
        const status = await inspect(tabId);
        if (!status.supported) throw new Error("Not HTML");
        const injection = { target: { tabId, frameIds: [0] }, css, origin: "USER" };
        if (opacity === 100) {
          // Removing this exact rule also repairs stale state after extension reload.
          await chrome.scripting.removeCSS(injection);
          await chrome.scripting.removeCSS({ ...injection, css: legacyCss });
        } else if (!status.styleInstalled) {
          await chrome.scripting.removeCSS(injection);
          await chrome.scripting.removeCSS({ ...injection, css: legacyCss });
          await chrome.scripting.insertCSS(injection);
        }
        const image = opacity === 100 || !backgroundSettings.imageEnabled ? null : backgroundImage;
        const extra = image?.id && status.backgroundId === image.id ? {} : {
          // Do not expose the source file name or metadata to a web page.
          backgroundImage: image ? { id: image.id, dataUrl: image.dataUrl } : null,
        };
        const location = expectedUrl ? new URL(expectedUrl) : null;
        if (location) location.hash = "";
        await send(tabId, "PAGE_APPLY", { opacity, backgroundSettings, styleInstalled: opacity !== 100, pageUrl: location?.href ?? null, ...extra });
      } catch {
        throw new AppError("APPLY_FAILED", "页面应用失败。请检查网站访问权限，或等待页面加载后重试。");
      }
    },
  };
}