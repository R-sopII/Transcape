import { AppError } from "./protocol.js";

export const POPUP_THEME_KEY = "popupTheme";
export const DEFAULT_POPUP_THEME = "system";
export const SYSTEM_BASE_COLORS = Object.freeze({ light: "#ffffff", dark: "#171b24" });

export function validatePopupTheme(value) {
  if (!["system", "light", "dark"].includes(value)) {
    throw new AppError("INVALID_THEME", "请选择跟随系统、皓月白或日蚀黑。");
  }
  return value;
}

export function resolveBaseColor(settings, dark) {
  return settings.baseMode === "system" ? SYSTEM_BASE_COLORS[dark ? "dark" : "light"] : settings.color;
}
