import { AppError } from "./protocol.js";

export const BACKGROUND_SETTINGS_KEY = "backgroundSettings";
export const DEFAULT_BACKGROUND_SETTINGS = Object.freeze({ imageEnabled: true, imageOpacity: 100, baseMode: "system", color: "#ffffff" });
const keys = new Set(Object.keys(DEFAULT_BACKGROUND_SETTINGS));

export function validateBackgroundSettings(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some((key) => !keys.has(key))) {
    throw new AppError("INVALID_BACKGROUND_SETTINGS", "无效的背景设置。");
  }
  const { imageEnabled, imageOpacity, baseMode, color } = value;
  if (typeof imageEnabled !== "boolean" || !["system", "custom"].includes(baseMode)) {
    throw new AppError("INVALID_BACKGROUND_SETTINGS", "请选择有效的图片开关和底色来源。");
  }
  if (!Number.isInteger(imageOpacity) || imageOpacity < 0 || imageOpacity > 100) {
    throw new AppError("INVALID_BACKGROUND_SETTINGS", "图片不透明度必须是 0～100 之间的整数。");
  }
  if (typeof color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(color)) {
    throw new AppError("INVALID_BACKGROUND_SETTINGS", "请选择有效的底色。");
  }
  return Object.freeze({ imageEnabled, imageOpacity, baseMode, color: color.toLowerCase() });
}

export function patchBackgroundSettings(current, patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    throw new AppError("INVALID_BACKGROUND_SETTINGS", "无效的背景设置。");
  }
  return validateBackgroundSettings({ ...current, ...patch });
}

// Only storage reads accept legacy records. Messages use the strict current schema.
export function readBackgroundSettings(value, hasImage = false) {
  if (value === undefined || value === null) {
    return hasImage ? patchBackgroundSettings(DEFAULT_BACKGROUND_SETTINGS, { baseMode: "custom" }) : DEFAULT_BACKGROUND_SETTINGS;
  }
  if (typeof value === "object" && !Array.isArray(value) && "mode" in value) {
    const legacy = { mode: "image", imageOpacity: 100, color: "#ffffff", ...value };
    if (Object.keys(legacy).some((key) => !["mode", "imageOpacity", "color"].includes(key)) ||
        !["image", "color"].includes(legacy.mode)) {
      throw new AppError("INVALID_BACKGROUND_SETTINGS", "无效的旧版背景设置。");
    }
    // Retain both the image and previously chosen color; the layers now compose.
    return validateBackgroundSettings({
      imageEnabled: legacy.mode === "image", imageOpacity: legacy.imageOpacity,
      baseMode: "custom", color: legacy.color,
    });
  }
  return patchBackgroundSettings(DEFAULT_BACKGROUND_SETTINGS, value);
}
