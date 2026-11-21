import test from "node:test";
import assert from "node:assert/strict";
import { BACKGROUND_SETTINGS_KEY, DEFAULT_BACKGROUND_SETTINGS, validateBackgroundSettings, patchBackgroundSettings, readBackgroundSettings } from "../../extension/lib/background-settings.js";
import { createStateStore } from "../../extension/lib/state-store.js";
import { memoryArea, sampleBackground } from "./helpers.js";

function fixture(preferences = {}) {
  const local = memoryArea(preferences), session = memoryArea();
  return { local, session, store: createStateStore({ local, session }) };
}
const custom = (patch = {}) => ({ ...DEFAULT_BACKGROUND_SETTINGS, baseMode: "custom", ...patch });

test("settings normalize hex and allow independent image, fade and base", () => {
  const value = validateBackgroundSettings(custom({ imageEnabled: false, imageOpacity: 0, color: "#A1B2C3" }));
  assert.deepEqual(value, custom({ imageEnabled: false, imageOpacity: 0, color: "#a1b2c3" }));
  assert.ok(Object.isFrozen(value));
  assert.equal(patchBackgroundSettings(value, { imageOpacity: 100 }).imageEnabled, false);
  assert.equal(DEFAULT_BACKGROUND_SETTINGS.baseMode, "system");
});

test("settings reject legacy message schema, unsafe colors, invalid sources, booleans and numbers", () => {
  const invalid = [null, [], { mode: "image" }, { baseMode: "remote" }, { imageEnabled: 1 }, { imageEnabled: "true" },
    { color: "red" }, { color: "#abc" }, { color: "url(https://example.org)" }, { imageOpacity: -1 }, { imageOpacity: 101 },
    { imageOpacity: "50" }, { imageOpacity: 0.5 }, { imageOpacity: NaN }, { extra: "x" }];
  for (const patch of invalid) assert.throws(() => patchBackgroundSettings(DEFAULT_BACKGROUND_SETTINGS, patch), { code: "INVALID_BACKGROUND_SETTINGS" });
  assert.throws(() => validateBackgroundSettings({}), { code: "INVALID_BACKGROUND_SETTINGS" });
});

test("new installations follow the system; old image-only storage keeps its white base", async () => {
  const fresh = fixture(); await fresh.store.load();
  assert.deepEqual(fresh.store.getBackgroundSettings(), DEFAULT_BACKGROUND_SETTINGS);
  const old = fixture({ backgroundImage: sampleBackground(), defaultOpacity: 45 }); await old.store.load();
  assert.deepEqual(old.store.getBackgroundSettings(), custom());
  assert.equal(old.store.getBackground().id, "test-image");
  assert.equal(old.store.getDefault(), 45);
  assert.equal(BACKGROUND_SETTINGS_KEY in old.local.snapshot(), false);
});

test("legacy color mode keeps the image disabled, custom base and fade without deleting any pixels", async () => {
  const f = fixture({ backgroundImage: sampleBackground(), backgroundSettings: { mode: "color", imageOpacity: 35, color: "#AABBCC" } });
  await f.store.load();
  assert.deepEqual(f.store.getBackgroundSettings(), custom({ imageEnabled: false, imageOpacity: 35, color: "#aabbcc" }));
  assert.deepEqual(f.store.getBackground(), sampleBackground());
  await f.store.setBackgroundSettings({ imageEnabled: true });
  assert.equal("mode" in f.local.snapshot().backgroundSettings, false);
  assert.equal(f.store.getBackgroundSettings().color, "#aabbcc");
});

test("legacy image mode retains image, remembered color and fade as composited layers", async () => {
  const f = fixture({ backgroundImage: sampleBackground(), backgroundSettings: { mode: "image", imageOpacity: 42, color: "#123456" } });
  await f.store.load();
  assert.deepEqual(f.store.getBackgroundSettings(), custom({ imageOpacity: 42, color: "#123456" }));
  assert.deepEqual(f.store.getBackground(), sampleBackground());
  assert.deepEqual(readBackgroundSettings({ mode: "image" }), custom());
});

test("background preferences persist locally across sessions and source changes retain custom color", async () => {
  const f = fixture(); await f.store.load();
  await f.store.setBackgroundSettings({ baseMode: "custom", imageOpacity: 35, color: "#123456" });
  assert.deepEqual(f.session.snapshot(), {});
  const fresh = createStateStore({ local: f.local, session: memoryArea() }); await fresh.load();
  assert.deepEqual(fresh.getBackgroundSettings(), custom({ imageOpacity: 35, color: "#123456" }));
  await fresh.setBackgroundSettings({ baseMode: "system" });
  assert.equal(fresh.getBackgroundSettings().color, "#123456");
  assert.equal(fresh.getBackgroundSettings().imageOpacity, 35);
});

test("failed background writes do not change cached settings or stored image bytes", async () => {
  const f = fixture({ backgroundImage: sampleBackground() }); await f.store.load();
  f.local.failSet();
  await assert.rejects(f.store.setBackgroundSettings({ baseMode: "system", imageOpacity: 12 }), { code: "STORAGE_FAILED" });
  assert.deepEqual(f.store.getBackgroundSettings(), custom());
  assert.deepEqual(f.local.snapshot().backgroundImage, sampleBackground());
});

test("upload atomically enables image without changing base or fade; clearing leaves the base", async () => {
  const f = fixture(); await f.store.load();
  await f.store.setBackgroundSettings({ imageEnabled: false, baseMode: "custom", imageOpacity: 40, color: "#abcdef" });
  f.local.failSet();
  await assert.rejects(f.store.setBackground(sampleBackground()), { code: "STORAGE_FAILED" });
  assert.equal(f.store.getBackground(), null);
  assert.equal(f.store.getBackgroundSettings().imageEnabled, false);
  await f.store.setBackground(sampleBackground());
  assert.deepEqual(f.store.getBackgroundSettings(), custom({ imageOpacity: 40, color: "#abcdef" }));
  await f.store.setBackground(null);
  assert.deepEqual(f.store.getBackgroundSettings(), custom({ imageOpacity: 40, color: "#abcdef" }));
  assert.equal("backgroundImage" in f.local.snapshot(), false);
});

test("corrupt saved background settings recover without discarding images or defaults", async () => {
  for (const backgroundSettings of [{ mode: "bad", color: "evil" }, { baseMode: "remote" }, [], { mode: "color", extra: true }]) {
    const f = fixture({ backgroundImage: sampleBackground(), backgroundSettings, defaultOpacity: 60 }); await f.store.load();
    assert.deepEqual(f.store.getBackgroundSettings(), DEFAULT_BACKGROUND_SETTINGS);
    assert.equal(f.store.getBackground().id, "test-image");
    assert.equal(f.store.getDefault(), 60);
  }
});
