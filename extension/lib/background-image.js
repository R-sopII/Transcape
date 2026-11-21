import { AppError } from "./protocol.js";

export const BACKGROUND_KEY = "backgroundImage";
export const MAX_SOURCE_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_IMAGE_EDGE = 2560;
export const MAX_SOURCE_PIXELS = 40_000_000;
export const SOURCE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

export function validateBackgroundImage(value) {
  const invalid = () => { throw new AppError("INVALID_IMAGE", "背景图片无效，请重新选择 PNG、JPG 或 WebP 图片。"); };
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
  const { id, dataUrl, width, height, bytes } = value;
  if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) return invalid();
  if (![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= MAX_IMAGE_EDGE)) return invalid();
  if (!Number.isInteger(bytes) || bytes < 12 || bytes > MAX_IMAGE_BYTES) return invalid();
  if (typeof dataUrl !== "string" || dataUrl.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 32) return invalid();
  const match = /^data:image\/(png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match || match[2].length % 4 !== 0) return invalid();
  const padding = match[2].endsWith("==") ? 2 : match[2].endsWith("=") ? 1 : 0;
  if (match[2].length / 4 * 3 - padding !== bytes) return invalid();
  const header = atob(match[2].slice(0, 16));
  if (match[1] === "png" ? !header.startsWith("\x89PNG\r\n\x1a\n") :
      !(header.startsWith("RIFF") && header.slice(8, 12) === "WEBP")) return invalid();
  const name = typeof value.name === "string" ? value.name.replace(/[\x00-\x1f\x7f]/g, "").slice(0, 120) : "本地图片";
  return Object.freeze({ id, dataUrl, width, height, bytes, name: name || "本地图片" });
}

export function backgroundSummary(image) {
  if (!image) return null;
  const { id, name, width, height, bytes } = image;
  return { id, name, width, height, bytes };
}
