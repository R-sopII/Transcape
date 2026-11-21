import { AppError, pageSupport, validateOpacity } from "./protocol.js";
import { validateBackgroundSettings } from "./background-settings.js";
import { backgroundSummary, validateBackgroundImage } from "./background-image.js";

export const PROFILES_KEY = "urlProfiles";
export const PROFILE_TAB_PREFIX = "profileTab:";
export const MAX_PROFILES = 100;
const draftKeys = new Set(["id", "name", "scope", "url", "opacity", "backgroundSettings", "backgroundImage"]);
const invalid = (message = "网址配置无效，请检查后重试。") => new AppError("INVALID_PROFILE", message);

export function normalizeProfileUrl(value, scope = "page") {
  if (!["page", "site"].includes(scope) || typeof value !== "string" || value.length > 4096) throw invalid("请选择有效的匹配范围，并填写完整的 HTTP/HTTPS 网址。");
  let url;
  try { url = new URL(value.trim()); } catch { throw invalid("请填写完整网址，例如 https://example.com/page。"); }
  if (!pageSupport(url.href).supported || url.username || url.password) throw invalid("仅支持普通 HTTP/HTTPS 网址，不支持受保护页面或带账号密码的网址。");
  url.hash = "";
  const normalized = scope === "site" ? url.origin : url.href;
  if (normalized.length > 4096) throw invalid("规范化后的网址过长，请缩短网址或选择整个网站。");
  return normalized;
}

export function validateProfileId(id) {
  if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) throw invalid();
  return id;
}

export function validateProfileDraft(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !draftKeys.has(key))) throw invalid();
  const { scope, opacity } = value;
  if (!["page", "site"].includes(scope)) throw invalid("请选择此网页或整个网站的匹配范围。");
  const id = value.id == null ? null : validateProfileId(value.id);
  if (value.name !== undefined && (typeof value.name !== "string" || value.name.length > 120 || /[\x00-\x1f\x7f]/.test(value.name))) throw invalid("配置名称不能超过 120 个字符或包含控制字符。");
  const name = (value.name ?? "").trim();
  const url = normalizeProfileUrl(value.url, scope);
  validateOpacity(opacity);
  const backgroundSettings = validateBackgroundSettings(value.backgroundSettings);
  const backgroundImage = value.backgroundImage === null ? null : validateBackgroundImage(value.backgroundImage);
  return Object.freeze({ id, name, scope, url, opacity, backgroundSettings, backgroundImage });
}

export function profileKey(profile) { return profile.scope + ":" + profile.url; }
export function matchProfile(profiles, url) {
  let page, site;
  try { page = normalizeProfileUrl(url); site = new URL(page).origin; } catch { return null; }
  return profiles.find(profile => profile.scope === "page" && profile.url === page) ??
    profiles.find(profile => profile.scope === "site" && profile.url === site) ?? null;
}
export function profileSummary(profile) {
  if (!profile) return null;
  return { id: profile.id, revision: profile.revision, name: profile.name, scope: profile.scope, url: profile.url,
    opacity: profile.opacity, backgroundSettings: profile.backgroundSettings, backgroundImage: backgroundSummary(profile.backgroundImage) };
}

// Snapshots share identical image data within the catalog; no remote references.
export function encodeProfileCatalog(profiles) {
  const images = [], indexes = new Map();
  const records = profiles.map(({ backgroundImage, ...profile }) => {
    let imageIndex = null;
    if (backgroundImage) {
      if (!indexes.has(backgroundImage.dataUrl)) {
        indexes.set(backgroundImage.dataUrl, images.length);
        images.push(backgroundImage);
      }
      imageIndex = indexes.get(backgroundImage.dataUrl);
    }
    return { ...profile, imageIndex, imageName: backgroundImage?.name ?? null };
  });
  return { version: 1, profiles: records, images };
}

export function decodeProfileCatalog(value) {
  if (!value || value.version !== 1 || !Array.isArray(value.profiles) || !Array.isArray(value.images) ||
      value.profiles.length > MAX_PROFILES || value.images.length > MAX_PROFILES) return [];
  const images = value.images.map(image => { try { return validateBackgroundImage(image); } catch { return null; } });
  const result = [], ids = new Set(), keys = new Set();
  for (const record of value.profiles) {
    try {
      if (!record || !Number.isSafeInteger(record.revision) || record.revision < 1) continue;
      const { revision, imageIndex, imageName, ...draft } = record;
      if (imageIndex !== null && (!Number.isInteger(imageIndex) || imageIndex < 0 || !images[imageIndex])) continue;
      const profile = Object.freeze({ ...validateProfileDraft({ ...draft, backgroundImage: imageIndex === null ? null : { ...images[imageIndex], name: imageName ?? images[imageIndex].name } }), revision });
      if (!profile.id || ids.has(profile.id) || keys.has(profileKey(profile))) continue;
      ids.add(profile.id); keys.add(profileKey(profile)); result.push(profile);
    } catch { /* A corrupt record must not discard other saved websites. */ }
  }
  return result;
}

export function validProfileTab(value) {
  try {
    validateProfileId(value?.profileId);
    return Number.isSafeInteger(value.revision) && value.revision > 0 &&
      (value.opacity === null || (Number.isInteger(value.opacity) && value.opacity >= 0 && value.opacity <= 100));
  } catch { return false; }
}

export async function snapshotProfileImage(image) {
  if (!image) return null;
  // Stable pixel-content IDs avoid stale canvas reuse and allow snapshot deduplication.
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(image.dataUrl));
  const id = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  return Object.freeze({ ...image, id });
}
