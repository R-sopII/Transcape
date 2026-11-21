(() => {
  "use strict";
  const CHANNEL = "chrome-page-opacity/v1";
  const key = "__chromePageOpacityBridgeV3__";
  const existing = globalThis[key];
  if (existing) {
    existing.sync();
    return;
  }

  const id = chrome.runtime.id;
  const marker = `data-cpo-${id}`;
  const property = `--cpo-${id}`;
  const imageMarker = `${marker}-image`;
  const hostTag = `cpo-backdrop-${id}`;
  const htmlNamespace = "http://www.w3.org/1999/xhtml";
  const supported = document.contentType === "text/html" || document.contentType === "application/xhtml+xml";
  let opacity = 100;
  let styleInstalled = false;
  let root = null;
  let hadStyleAttribute = false;
  let invalidated = false;
  let background = null;
  let backgroundSettings = null;
  const systemScheme = matchMedia("(prefers-color-scheme: dark)");

  function active() {
    if (invalidated) return false;
    try { return Boolean(chrome.runtime.id); } catch { return false; }
  }

  const rootObserver = new MutationObserver(() => applyRoot());
  const documentObserver = new MutationObserver(() => applyRoot());

  function releaseBackground() {
    if (!background) return;
    background.host.remove();
    if (background.canvas) background.canvas.width = background.canvas.height = 1;
    background = null;
  }

  function cleanRoot(element) {
    if (!element) return;
    element.removeAttribute(marker);
    element.removeAttribute(imageMarker);
    element.style.removeProperty(property);
    if (!hadStyleAttribute && element.style.length === 0) element.removeAttribute("style");
  }

  function applyRoot() {
    if (!active()) {
      rootObserver.disconnect();
      documentObserver.disconnect();
      releaseBackground();
      cleanRoot(root);
      invalidated = true;
      return;
    }
    const nextRoot = document.documentElement;
    if (!nextRoot) return;
    if (root !== nextRoot) {
      rootObserver.disconnect();
      cleanRoot(root);
      root = nextRoot;
      hadStyleAttribute = root.hasAttribute("style");
    }
    // Remove a stale, extension-owned layer left by an extension reload.
    for (const child of [...root.children]) {
      if (child.localName === hostTag && child !== background?.host) child.remove();
    }
    if (opacity === 100 || !supported) {
      rootObserver.disconnect();
      releaseBackground();
      cleanRoot(root);
      return;
    }
    const value = String(opacity / 100);
    if (root.style.getPropertyValue(property) !== value || root.style.getPropertyPriority(property) !== "important") {
      root.style.setProperty(property, value, "important");
    }
    if (!root.hasAttribute(marker)) root.setAttribute(marker, "");
    if (background) {
      if (!root.hasAttribute(imageMarker)) root.setAttribute(imageMarker, "");
      if (background.host.parentNode !== root) root.append(background.host);
    } else if (root.hasAttribute(imageMarker)) {
      root.removeAttribute(imageMarker);
    }
    rootObserver.observe(root, { childList: true, attributes: true, attributeFilter: ["style", marker, imageMarker] });
  }

  function createBackdrop() {
    const host = document.createElementNS(htmlNamespace, hostTag);
    host.setAttribute("aria-hidden", "true");
    host.inert = true;
    const shadow = host.attachShadow({ mode: "closed" });
    const surface = document.createElementNS(htmlNamespace, "div");
    surface.style.cssText = "all:initial!important;display:block!important;width:100%!important;height:100%!important;background:#fff!important;";
    shadow.append(surface);
    return { host, surface, canvas: null, id: null };
  }

  function validSettings(settings) {
    return settings && typeof settings.imageEnabled === "boolean" && ["system", "custom"].includes(settings.baseMode) &&
      Number.isInteger(settings.imageOpacity) && settings.imageOpacity >= 0 && settings.imageOpacity <= 100 &&
      typeof settings.color === "string" && /^#[0-9a-f]{6}$/i.test(settings.color);
  }

  async function prepareBackground(image) {
    if (!image || typeof image.id !== "string" || typeof image.dataUrl !== "string" || image.dataUrl.length > 2_800_000) {
      throw new Error("Invalid image");
    }
    const match = /^data:image\/(png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(image.dataUrl);
    if (!match) throw new Error("Invalid image");
    // Decode bytes without an <img>, URL, fetch, or web-accessible resource.
    // This also works on pages that disallow data: images in their CSP.
    const binary = atob(match[2]);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: `image/${match[1]}` }));
    try {
      if (bitmap.width > 2560 || bitmap.height > 2560) throw new Error("Image too large");
      const layer = createBackdrop();
      const canvas = document.createElementNS(htmlNamespace, "canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.style.cssText = "all:initial!important;display:block!important;width:100%!important;height:100%!important;object-fit:cover!important;pointer-events:none!important;";
      canvas.getContext("2d").drawImage(bitmap, 0, 0);
      layer.surface.append(canvas);
      return { ...layer, id: image.id, canvas };
    } finally { bitmap.close(); }
  }

  function updateBaseColor() {
    if (!active() || !background || !backgroundSettings) return;
    // Keep these system colors in sync with lib/appearance.js.
    const color = backgroundSettings.baseMode === "system" ?
      (systemScheme.matches ? "#171b24" : "#ffffff") : backgroundSettings.color;
    background.surface.style.setProperty("background-color", color, "important");
  }
  systemScheme.addEventListener("change", updateBaseColor);

  function sync() {
    if (!supported || !active()) return;
    try {
      chrome.runtime.sendMessage({ channel: CHANNEL, type: "PAGE_READY" }, () => {
        void chrome.runtime.lastError;
      });
    } catch { /* extension may have been reloaded */ }
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.channel !== CHANNEL || sender.id !== id) return false;
    if (message.type === "PAGE_STATUS") {
      respond({ ok: true, supported, styleInstalled, backgroundId: background?.id ?? null });
    } else if (message.type === "PAGE_APPLY") {
      // Ignore a late navigation request meant for a different document/SPA route.
      const currentUrl = new URL(location.href); currentUrl.hash = "";
      if (message.pageUrl && message.pageUrl !== currentUrl.href) {
        respond({ ok: false }); return false;
      }
      if (!Number.isInteger(message.opacity) || message.opacity < 0 || message.opacity > 100 || !validSettings(message.backgroundSettings)) {
        respond({ ok: false });
        return false;
      }
      (async () => {
        const settings = message.backgroundSettings;
        if (message.opacity === 100) releaseBackground();
        else {
          if (!settings.imageEnabled || message.backgroundImage === null) {
            if (background?.canvas) releaseBackground();
          } else if (message.backgroundImage !== undefined && message.backgroundImage.id !== background?.id) {
            const nextBackground = await prepareBackground(message.backgroundImage);
            releaseBackground();
            background = nextBackground;
          }
          if (!background) background = createBackdrop();
          if (background.canvas) background.canvas.style.setProperty("opacity", String(settings.imageOpacity / 100), "important");
        }
        backgroundSettings = settings;
        updateBaseColor();
        opacity = message.opacity;
        styleInstalled = Boolean(message.styleInstalled);
        applyRoot();
        return { ok: true };
      })().then(respond, () => respond({ ok: false }));
      return true;
    }
    return false;
  });

  globalThis[key] = { sync };
  if (supported) {
    documentObserver.observe(document, { childList: true });
    window.addEventListener("pageshow", (event) => {
      if (event.persisted) styleInstalled = false;
      sync();
    });
    sync();
  }
})();
