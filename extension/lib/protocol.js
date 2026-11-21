export const CHANNEL = "chrome-page-opacity/v1";
export const INITIAL_OPACITY = 100;
export const DEFAULT_KEY = "defaultOpacity";
export const TAB_KEY_PREFIX = "tab:";

export class AppError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "AppError";
    this.code = code;
  }
}

export function validateOpacity(value) {
  if (!Number.isInteger(value) || value < 0 || value > 100) {
    throw new AppError("INVALID_OPACITY", "不透明度必须是 0～100 之间的整数。");
  }
  return value;
}

export function isValidTabId(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function pageSupport(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { supported: false, reason: "此页面受浏览器保护。仅支持普通 HTTP/HTTPS 网页。" };
    }
    if (parsed.hostname === "chromewebstore.google.com" ||
        (parsed.hostname === "chrome.google.com" && parsed.pathname.startsWith("/webstore"))) {
      return { supported: false, reason: "Chrome 扩展商店不允许扩展修改页面。" };
    }
    return { supported: true, reason: "" };
  } catch {
    return { supported: false, reason: "无法访问此页面。请打开普通 HTTP/HTTPS 网页。" };
  }
}

export function styleFor(extensionId) {
  // Fixed USER rules are removable even after a worker or extension restart.
  const marker = `data-cpo-${extensionId}`;
  const property = `--cpo-${extensionId}`;
  const imageMarker = `${marker}-image`;
  const hostTag = `cpo-backdrop-${extensionId}`;
  const legacyCss = `:root[${marker}] { opacity: var(${property}) !important; }`;
  const imageRoot = `:root[${marker}][${imageMarker}]`;
  return {
    marker, property, imageMarker, hostTag, legacyCss,
    css: `${legacyCss}
${imageRoot} { opacity: 1 !important; background-color: #fff !important; background-image: none !important; }
${imageRoot} > body, ${imageRoot}::before, ${imageRoot}::after { opacity: var(${property}) !important; }
${imageRoot} > ${hostTag} { all: initial !important; display: block !important; position: fixed !important; inset: 0 !important; z-index: -2147483648 !important; pointer-events: none !important; background: #fff !important; visibility: visible !important; opacity: 1 !important; contain: strict !important; overflow: hidden !important; }`,
  };
}

export function errorResponse(error) {
  const known = error instanceof AppError;
  return {
    ok: false,
    error: {
      code: known ? error.code : "UNEXPECTED_ERROR",
      message: known ? error.message : "操作未完成，请刷新页面后重试。",
    },
  };
}
