import test from "node:test";
import assert from "node:assert/strict";
import { createStateStore, createSerialQueue } from "../../extension/lib/state-store.js";
import { validateOpacity, pageSupport, styleFor, errorResponse } from "../../extension/lib/protocol.js";
import { memoryArea, deferred } from "./helpers.js";

function fixture(localValues = {}, sessionValues = {}) {
  const local = memoryArea(localValues);
  const session = memoryArea(sessionValues);
  return { local, session, store: createStateStore({ local, session }) };
}

test("validates only integer percentages in the inclusive 0..100 range", () => {
  for (const value of [0, 1, 50, 100]) assert.equal(validateOpacity(value), value);
  for (const value of [-1, 101, .5, "50", null, undefined, NaN, Infinity, true]) assert.throws(() => validateOpacity(value), { code: "INVALID_OPACITY" });
});

test("supports HTTP/HTTPS but rejects protected pages and both store URLs", () => {
  for (const url of ["https://example.org", "http://localhost:8080/test"]) assert.equal(pageSupport(url).supported, true);
  for (const url of [undefined, "bad", "chrome://newtab", "file:///test.html", "about:blank", "https://chromewebstore.google.com/detail/x", "https://chrome.google.com/webstore/detail/x"]) assert.equal(pageSupport(url).supported, false);
});

test("new tabs snapshot defaults while existing tabs stay independent", async () => {
  const { store } = fixture();
  await store.load();
  assert.equal(await store.ensureTab(1), 100);
  await store.setTab(1, 40);
  await store.setDefault(65);
  assert.equal(await store.ensureTab(1), 40);
  assert.equal(await store.ensureTab(2), 65);
  await store.setTab(2, 0);
  assert.equal(store.getTab(1), 40);
  assert.equal(store.getTab(2), 0);
});

test("session snapshots survive worker recreation but not a fresh session", async () => {
  const { local, session, store } = fixture();
  await store.load();
  await store.setDefault(72);
  await store.setTab(7, 31);
  const recreated = createStateStore({ local, session });
  await recreated.load();
  assert.equal(await recreated.ensureTab(7), 31);
  const restarted = createStateStore({ local, session: memoryArea() });
  await restarted.load();
  assert.equal(await restarted.ensureTab(7), 72);
});

test("closing and replacing tabs clean up old keys", async () => {
  const { store, session } = fixture({}, { "tab:1": 22, "tab:2": 44, "tab:99": 9 });
  await store.load();
  await store.prune([1, 2]);
  assert.equal(store.getTab(99), undefined);
  await store.replaceTab(3, 1);
  assert.equal(store.getTab(3), 22);
  assert.equal(store.getTab(1), undefined);
  await store.removeTab(2);
  assert.deepEqual(session.snapshot(), { "tab:3": 22 });
});

test("failed writes do not update in-memory state", async () => {
  const { store, local, session } = fixture({ defaultOpacity: 60 });
  await store.load();
  await store.ensureTab(1);
  session.failSet();
  await assert.rejects(store.setTab(1, 20), { code: "STORAGE_FAILED" });
  assert.equal(store.getTab(1), 60);
  local.failSet();
  await assert.rejects(store.setDefault(90), { code: "STORAGE_FAILED" });
  assert.equal(store.getDefault(), 60);
});

test("corrupt persisted values recover to 100 without accepting invalid tab keys", async () => {
  const { store } = fixture({ defaultOpacity: "bad" }, { "tab:1": -5, "tab:2": 0, "tab:-1": 50, other: 60 });
  await store.load();
  assert.equal(store.getDefault(), 100);
  assert.equal(store.getTab(1), 100);
  assert.equal(store.getTab(2), 0);
  assert.equal(store.getTab(-1), undefined);
  await assert.rejects(store.ensureTab(-1), { code: "INVALID_TAB" });
});

test("serial queue preserves order and recovers after rejection", async () => {
  const queue = createSerialQueue();
  const gate = deferred();
  const events = [];
  const first = queue.run(async () => { events.push(1); await gate.promise; events.push(2); });
  const second = queue.run(() => { events.push(3); throw new Error("expected"); });
  const rejection = assert.rejects(second, /expected/);
  const third = queue.run(() => events.push(4));
  await Promise.resolve();
  assert.deepEqual(events, [1]);
  gate.resolve();
  await Promise.all([first, rejection, third]);
  assert.deepEqual(events, [1, 2, 3, 4]);
});

test("stylesheet is fixed and extension-specific; unexpected errors do not leak URLs", () => {
  const style = styleFor("abc");
  assert.equal(style.legacyCss, ":root[data-cpo-abc] { opacity: var(--cpo-abc) !important; }");
  assert.ok(style.css.startsWith(style.legacyCss));
  assert.ok(style.css.includes("cpo-backdrop-abc"));
  assert.ok(!style.css.includes("url("));
  assert.equal(errorResponse(new Error("https://private.example")).error.code, "UNEXPECTED_ERROR");
  assert.ok(!JSON.stringify(errorResponse(new Error("https://private.example"))).includes("private.example"));
});