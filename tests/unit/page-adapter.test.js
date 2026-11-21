import test from "node:test";
import assert from "node:assert/strict";
import { sampleBackground } from "./helpers.js";
import { createChromePages } from "../../extension/lib/page-adapter.js";

function fixture() {
  const calls = [];
  let installed = false;
  let bridge = true;
  let blocked = false;
  let backgroundId = null;
  const chrome = {
    runtime: { id: "test" },
    tabs: { async sendMessage(tabId, message, options) {
      calls.push(["message", message.type, options, message]);
      if (!bridge || blocked) throw new Error("missing");
      if (message.type === "PAGE_STATUS") return { ok: true, supported: true, styleInstalled: installed, backgroundId };
      installed = message.styleInstalled;
      if (message.backgroundImage !== undefined) backgroundId = message.backgroundImage?.id ?? null;
      return { ok: true };
    } },
    scripting: {
      async executeScript(options) { if (blocked) throw new Error("denied"); bridge = true; calls.push(["execute", options]); },
      async insertCSS(options) { calls.push(["insert", options]); },
      async removeCSS(options) { calls.push(["remove", options]); },
    },
  };
  return { pages: createChromePages(chrome), calls, loseBridge() { bridge = false; }, block() { blocked = true; } };
}

test("installs USER stylesheet only once per document and always targets top frame", async () => {
  const f = fixture();
  await f.pages.apply(1, 40);
  await f.pages.apply(1, 20);
  const inserts = f.calls.filter(([type]) => type === "insert");
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0][1].origin, "USER");
  assert.deepEqual(inserts[0][1].target, { tabId: 1, frameIds: [0] });
});

test("100 removes the exact owned stylesheet rather than forcing opacity 1", async () => {
  const f = fixture();
  await f.pages.apply(1, 0);
  await f.pages.apply(1, 100);
  const removals = f.calls.filter(([type]) => type === "remove");
  assert.equal(removals.length, 4); // v1 and v2 rules, on installation and reset
  assert.ok(removals.every(([, options]) => options.origin === "USER"));
  assert.equal(removals[0][1].css, removals[2][1].css);
  assert.equal(removals[1][1].css, removals[3][1].css);
});

test("missing content bridge is injected only into the top frame", async () => {
  const f = fixture();
  f.loseBridge();
  await f.pages.apply(4, 50);
  const execute = f.calls.find(([type]) => type === "execute");
  assert.deepEqual(execute[1], { target: { tabId: 4, frameIds: [0] }, files: ["content.js"] });
});

test("blocked applications provide a safe user-facing failure", async () => {
  const f = fixture();
  f.block();
  await assert.rejects(f.pages.apply(1, 50), { code: "APPLY_FAILED" });
});
test("sends image pixels only on change and never file metadata; reset clears the layer", async () => {
  const f = fixture();
  const image = sampleBackground();
  await f.pages.apply(1, 50, image);
  await f.pages.apply(1, 25, image);
  await f.pages.apply(1, 100, image);
  const messages = f.calls.filter(([kind, type]) => kind === "message" && type === "PAGE_APPLY").map((entry) => entry[3]);
  assert.deepEqual(messages[0].backgroundImage, { id: image.id, dataUrl: image.dataUrl });
  assert.equal("backgroundImage" in messages[1], false);
  assert.equal(messages[2].backgroundImage, null);
});

test("image fade changes send settings only, without resending pixels or reinstalling CSS", async () => {
  const f = fixture();
  const image = sampleBackground();
  const settings = { imageEnabled: true, baseMode: "custom", imageOpacity: 100, color: "#ffffff" };
  await f.pages.apply(1, 30, image, settings);
  await f.pages.apply(1, 30, image, { ...settings, imageOpacity: 20 });
  const messages = f.calls.filter(([kind, type]) => kind === "message" && type === "PAGE_APPLY").map((entry) => entry[3]);
  assert.equal(messages[1].backgroundSettings.imageOpacity, 20);
  assert.equal("backgroundImage" in messages[1], false);
  assert.equal(f.calls.filter(([kind]) => kind === "insert").length, 1);
});

test("disabled image never transfers pixels; enabling it preserves custom base and sends pixels once", async () => {
  const f = fixture();
  const image = sampleBackground();
  const settings = { imageEnabled: false, baseMode: "custom", imageOpacity: 45, color: "#123456" };
  await f.pages.apply(1, 40, image, settings);
  await f.pages.apply(1, 40, image, { ...settings, imageEnabled: true, baseMode: "custom" });
  await f.pages.apply(1, 40, image, { ...settings, imageEnabled: true, baseMode: "custom", imageOpacity: 0 });
  const messages = f.calls.filter(([kind, type]) => kind === "message" && type === "PAGE_APPLY").map((entry) => entry[3]);
  assert.equal(messages[0].backgroundImage, null);
  assert.equal(messages[0].backgroundSettings.color, "#123456");
  assert.equal(messages[1].backgroundImage.dataUrl, image.dataUrl);
  assert.equal("backgroundImage" in messages[2], false);
});

test("navigation-bound payloads preserve query parameters and ignore fragments", async () => {
  const f = fixture();
  await f.pages.apply(1, 30, null, undefined, "https://example.com/a?q=1#part");
  const message = f.calls.find(([kind, type]) => kind === "message" && type === "PAGE_APPLY")[3];
  assert.equal(message.pageUrl, "https://example.com/a?q=1");
});
