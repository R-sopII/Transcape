import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { validatePopupTheme, resolveBaseColor, SYSTEM_BASE_COLORS } from "../../extension/lib/appearance.js";
import { DEFAULT_BACKGROUND_SETTINGS } from "../../extension/lib/background-settings.js";
import { createStateStore } from "../../extension/lib/state-store.js";
import { memoryArea } from "./helpers.js";

test("popup theme accepts only the three named themes", () => {
  for (const theme of ["system", "light", "dark"]) assert.equal(validatePopupTheme(theme), theme);
  for (const theme of [null, undefined, {}, [], "white", "", 0]) assert.throws(() => validatePopupTheme(theme), { code: "INVALID_THEME" });
});
test("system base resolves independently from custom colors and popup themes", () => {
  assert.equal(resolveBaseColor(DEFAULT_BACKGROUND_SETTINGS, false), "#ffffff");
  assert.equal(resolveBaseColor(DEFAULT_BACKGROUND_SETTINGS, true), "#171b24");
  const custom = { ...DEFAULT_BACKGROUND_SETTINGS, baseMode: "custom", color: "#abc123" };
  assert.equal(resolveBaseColor(custom, true), "#abc123");
  assert.equal(resolveBaseColor(custom, false), "#abc123");
});
test("classic content-script colors stay consistent with the shared preview palette", async () => {
  const source = await readFile(new URL("../../extension/content.js", import.meta.url), "utf8");
  for (const color of Object.values(SYSTEM_BASE_COLORS)) assert.ok(source.includes('"' + color + '"'));
});
test("theme persists only locally and failures leave last saved theme intact", async () => {
  const local = memoryArea(), session = memoryArea();
  const store = createStateStore({ local, session }); await store.load();
  assert.equal(store.getPopupTheme(), "system");
  await store.setPopupTheme("dark");
  assert.deepEqual(local.snapshot(), { popupTheme: "dark" });
  assert.deepEqual(session.snapshot(), {});
  local.failSet();
  await assert.rejects(store.setPopupTheme("light"), { code: "STORAGE_FAILED" });
  assert.equal(store.getPopupTheme(), "dark");
  const fresh = createStateStore({ local, session: memoryArea() }); await fresh.load();
  assert.equal(fresh.getPopupTheme(), "dark");
  await assert.rejects(fresh.setPopupTheme("invalid"), { code: "INVALID_THEME" });
  assert.equal(fresh.getPopupTheme(), "dark");
});
test("corrupt saved themes recover to system without changing background settings", async () => {
  const store = createStateStore({ local: memoryArea({ popupTheme: "invalid" }), session: memoryArea() }); await store.load();
  assert.equal(store.getPopupTheme(), "system");
  assert.deepEqual(store.getBackgroundSettings(), DEFAULT_BACKGROUND_SETTINGS);
});
