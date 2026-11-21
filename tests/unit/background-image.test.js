import test from "node:test";
import assert from "node:assert/strict";
import { validateBackgroundImage, backgroundSummary, MAX_IMAGE_BYTES } from "../../extension/lib/background-image.js";
import { createStateStore } from "../../extension/lib/state-store.js";
import { importBackgroundImage } from "../../extension/lib/image-import.js";
import { memoryArea, sampleBackground } from "./helpers.js";

test("background validation allows bounded processed pixels and strips unneeded metadata", () => {
  const image = validateBackgroundImage(sampleBackground({ name: "a\u0000b.png", extra: "private" }));
  assert.equal(image.name, "ab.png");
  assert.equal("extra" in image, false);
  assert.ok(Object.isFrozen(image));
  assert.equal("dataUrl" in backgroundSummary(image), false);
  assert.equal(backgroundSummary(null), null);
});

test("background validation refuses remote URLs, scripts, SVG, oversized or corrupt records", () => {
  for (const value of [null, [], {}, sampleBackground({ dataUrl: "https://example.org/a.png" }),
    sampleBackground({ dataUrl: "data:image/svg+xml;base64,PHN2Zy8+" }),
    sampleBackground({ bytes: MAX_IMAGE_BYTES + 1 }), sampleBackground({ width: 2561 }),
    sampleBackground({ id: "bad id!" }), sampleBackground({ dataUrl: "data:image/png;base64,AAAAAAAAAAAAAAAA" }),
    sampleBackground({ bytes: 100 }), sampleBackground({ dataUrl: "data:image/png;base64,%%%%" })]) {
    assert.throws(() => validateBackgroundImage(value), { code: "INVALID_IMAGE" });
  }
});

test("background persists only in local storage across sessions and can be replaced or cleared", async () => {
  const local = memoryArea();
  const session = memoryArea();
  const store = createStateStore({ local, session });
  await store.load();
  await store.setBackground(sampleBackground());
  assert.deepEqual(session.snapshot(), {});
  const restarted = createStateStore({ local, session: memoryArea() });
  await restarted.load();
  assert.equal(restarted.getBackground().id, "test-image");
  await restarted.setBackground(sampleBackground({ id: "replacement" }));
  assert.equal(local.snapshot().backgroundImage.id, "replacement");
  await restarted.setBackground(null);
  assert.equal("backgroundImage" in local.snapshot(), false);
});

test("background write and deletion failures do not change the cached value", async () => {
  const local = memoryArea();
  const store = createStateStore({ local, session: memoryArea() });
  await store.load();
  await store.setBackground(sampleBackground());
  local.failSet();
  await assert.rejects(store.setBackground(sampleBackground({ id: "other" })), { code: "STORAGE_FAILED" });
  assert.equal(store.getBackground().id, "test-image");
  local.failRemove();
  await assert.rejects(store.setBackground(null), { code: "STORAGE_FAILED" });
  assert.equal(store.getBackground().id, "test-image");
});

test("corrupt stored images do not prevent loading default opacity or tab snapshots", async () => {
  const store = createStateStore({ local: memoryArea({ backgroundImage: { dataUrl: "bad" }, defaultOpacity: 60 }), session: memoryArea({ "tab:1": 30 }) });
  await store.load();
  assert.equal(store.getBackground(), null);
  assert.equal(store.getDefault(), 60);
  assert.equal(store.getTab(1), 30);
});

test("image importer rejects unsupported, empty, oversized, or spoofed input before decoding", async () => {
  await assert.rejects(importBackgroundImage({ type: "image/svg+xml", size: 10 }), /PNG/);
  await assert.rejects(importBackgroundImage({ type: "image/png", size: 0 }), /10 MB/);
  await assert.rejects(importBackgroundImage({ type: "image/jpeg", size: 11 * 1024 * 1024 }), /10 MB/);
  const fake = new Blob(["<svg>not an image</svg>"], { type: "image/png" });
  await assert.rejects(importBackgroundImage(fake), /PNG/);
});