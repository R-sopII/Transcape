import test from "node:test";
import assert from "node:assert/strict";
import { createStateStore } from "../../extension/lib/state-store.js";
import { createPageController } from "../../extension/lib/page-controller.js";
import { CHANNEL } from "../../extension/lib/protocol.js";
import { memoryArea, sampleBackground } from "./helpers.js";

async function fixture() {
  const local = memoryArea();
  const session = memoryArea();
  const store = createStateStore({ local, session });
  const openTabs = new Map([[1, { id: 1, url: "https://example.org" }], [2, { id: 2, url: "https://example.org" }], [3, { id: 3, url: "chrome://version" }]]);
  const applied = new Map();
  const backgrounds = new Map();
  const settings = new Map();
  let failApply = false;
  const pages = {
    async inspect() { return { supported: true }; },
    async apply(id, opacity, image, configuration) { if (failApply) throw new Error("blocked"); applied.set(id, opacity); backgrounds.set(id, image); settings.set(id, configuration); },
  };
  const tabs = {
    async get(id) { if (!openTabs.has(id)) throw new Error("closed"); return openTabs.get(id); },
    async query() { return [...openTabs.values()]; },
  };
  const controller = createPageController({ store, pages, tabs });
  await controller.initialize();
  return { controller, store, session, local, openTabs, applied, backgrounds, settings, failApply() { failApply = true; } };
}

test("same URL tabs remain independent; setting a default does not apply existing pages", async () => {
  const f = await fixture();
  await f.controller.setOpacity(1, 40);
  await f.controller.setDefault(65);
  assert.equal((await f.controller.getState(1)).opacity, 40);
  assert.equal((await f.controller.getState(2)).opacity, 100);
  f.openTabs.set(4, { id: 4, url: "https://example.org" });
  await f.controller.created(f.openTabs.get(4));
  assert.equal((await f.controller.getState(4)).opacity, 65);
});

test("reload / navigation / pageReady use the tab snapshot", async () => {
  const f = await fixture();
  await f.controller.setOpacity(1, 25);
  f.openTabs.set(1, { id: 1, url: "https://other.example" });
  await f.controller.pageReady(1);
  assert.equal(f.applied.get(1), 25);
});

test("unsupported pages report a reason and never apply CSS", async () => {
  const f = await fixture();
  const state = await f.controller.getState(3);
  assert.equal(state.supported, false);
  assert.ok(state.reason);
  await assert.rejects(f.controller.setOpacity(3, 50), { code: "UNSUPPORTED_PAGE" });
  assert.equal(f.applied.has(3), false);
  assert.equal((await f.controller.setDefault(30)).defaultOpacity, 30);
});

test("closed and missing tabs are handled without breaking default controls", async () => {
  const f = await fixture();
  await assert.rejects(f.controller.getState(99), { code: "TAB_CLOSED" });
  assert.equal((await f.controller.getState(null)).supported, false);
  assert.equal((await f.controller.setDefault(0)).defaultOpacity, 0);
});

test("failed page applications do not save a false success", async () => {
  const f = await fixture();
  f.failApply();
  await assert.rejects(f.controller.setOpacity(1, 33));
  assert.equal(f.store.getTab(1), 100);
});

test("failed persistence rolls page appearance back", async () => {
  const f = await fixture();
  f.session.failSet();
  await assert.rejects(f.controller.setOpacity(1, 33), { code: "STORAGE_FAILED" });
  assert.equal(f.store.getTab(1), 100);
  assert.equal(f.applied.get(1), 100);
});

test("dispatch rejects unknown operations and invalid percentages", async () => {
  const f = await fixture();
  await assert.rejects(f.controller.dispatch({ channel: CHANNEL, type: "UNKNOWN" }), { code: "INVALID_MESSAGE" });
  await assert.rejects(f.controller.dispatch({ channel: CHANNEL, type: "SET_DEFAULT", opacity: 101 }), { code: "INVALID_OPACITY" });
  assert.equal((await f.controller.dispatch({ channel: CHANNEL, type: "GET_STATE", tabId: 1 })).opacity, 100);
});
test("read state still exposes default controls if applying the page fails", async () => {
  const f = await fixture();
  f.failApply();
  const state = await f.controller.getState(1);
  assert.equal(state.supported, false);
  assert.ok(state.reason);
  assert.equal(state.defaultOpacity, 100);
  assert.equal((await f.controller.setDefault(35)).defaultOpacity, 35);
});

test("global background updates all supported tabs without changing their individual opacity", async () => {
  const f = await fixture();
  await f.controller.setOpacity(1, 25);
  const image = sampleBackground();
  const result = await f.controller.dispatch({ channel: CHANNEL, type: "SET_BACKGROUND", backgroundImage: image });
  assert.equal(result.updatedTabs, 2);
  assert.equal(f.applied.get(1), 25);
  assert.equal(f.applied.get(2), 100);
  assert.equal(f.backgrounds.has(3), false);
  assert.equal(f.backgrounds.get(1).id, image.id);
  const state = await f.controller.getState(1);
  assert.equal(state.backgroundImage.id, image.id);
  assert.equal("dataUrl" in state.backgroundImage, false);
  assert.deepEqual((await f.controller.dispatch({ channel: CHANNEL, type: "GET_BACKGROUND" })).backgroundImage, image);
  await f.controller.dispatch({ channel: CHANNEL, type: "CLEAR_BACKGROUND" });
  assert.equal(f.backgrounds.get(1), null);
  assert.equal(f.store.getTab(1), 25);
});

test("background persistence failure leaves previous pages and image intact", async () => {
  const f = await fixture();
  await f.controller.setBackground(sampleBackground());
  f.local.failSet();
  await assert.rejects(f.controller.setBackground(sampleBackground({ id: "new" })), { code: "STORAGE_FAILED" });
  assert.equal(f.backgrounds.get(1).id, "test-image");
  assert.equal(f.store.getBackground().id, "test-image");
});

test("background is still saved on protected pages and inaccessible tabs retry later", async () => {
  const f = await fixture();
  f.failApply();
  const result = await f.controller.setBackground(sampleBackground());
  assert.equal(result.skippedTabs, 2);
  assert.equal(f.store.getBackground().id, "test-image");
  assert.equal((await f.controller.getState(3)).backgroundImage.id, "test-image");
});

test("background settings propagate to all supported tabs without changing per-tab opacity or default", async () => {
  const f = await fixture();
  await f.controller.setOpacity(1, 20);
  await f.controller.setDefault(65);
  const state = await f.controller.dispatch({ channel: CHANNEL, type: "SET_BACKGROUND_SETTINGS", settings: { baseMode: "custom", color: "#102030", imageOpacity: 25 } });
  assert.equal(state.updatedTabs, 2);
  assert.deepEqual(f.settings.get(1), { imageEnabled: true, baseMode: "custom", color: "#102030", imageOpacity: 25 });
  assert.equal(f.applied.get(1), 20);
  assert.equal(f.applied.get(2), 100);
  assert.equal(f.settings.has(3), false);
  assert.equal(f.store.getDefault(), 65);
  f.openTabs.set(4, { id: 4, url: "https://new.example" });
  await f.controller.created(f.openTabs.get(4));
  await f.controller.pageReady(4);
  assert.equal(f.applied.get(4), 65);
  assert.equal(f.settings.get(4).baseMode, "custom");
});

test("failed background settings save does not apply a false appearance", async () => {
  const f = await fixture();
  await f.controller.setBackgroundSettings({ imageOpacity: 70 });
  f.local.failSet();
  await assert.rejects(f.controller.setBackgroundSettings({ baseMode: "custom", imageOpacity: 0 }), { code: "STORAGE_FAILED" });
  assert.equal(f.settings.get(1).baseMode, "system");
  assert.equal(f.settings.get(1).imageOpacity, 70);
  assert.equal(f.store.getBackgroundSettings().imageOpacity, 70);
});

test("protected-page state includes background settings and rejects invalid updates without mutation", async () => {
  const f = await fixture();
  await f.controller.setBackgroundSettings({ baseMode: "custom", color: "#abcdef" });
  assert.equal((await f.controller.getState(3)).backgroundSettings.color, "#abcdef");
  await assert.rejects(f.controller.setBackgroundSettings({ color: "url(evil)" }), { code: "INVALID_BACKGROUND_SETTINGS" });
  assert.equal(f.store.getBackgroundSettings().color, "#abcdef");
});

test("popup theme dispatch never applies web pages or changes their settings", async () => {
  const f = await fixture();
  assert.deepEqual(await f.controller.dispatch({ channel: CHANNEL, type: "GET_THEME" }), { popupTheme: "system" });
  assert.deepEqual(await f.controller.dispatch({ channel: CHANNEL, type: "SET_THEME", theme: "dark" }), { popupTheme: "dark" });
  assert.equal(f.applied.size, 0);
  assert.equal(f.store.getDefault(), 100);
  assert.equal(f.store.getBackgroundSettings().baseMode, "system");
  f.local.failSet();
  await assert.rejects(f.controller.dispatch({ channel: CHANNEL, type: "SET_THEME", theme: "light" }), { code: "STORAGE_FAILED" });
  assert.equal(f.store.getPopupTheme(), "dark");
  assert.equal(f.applied.size, 0);
});

const profileDraft = (patch = {}) => ({ name: "独立配置", scope: "page", url: "https://example.org/", opacity: 30,
  backgroundSettings: { imageEnabled: false, imageOpacity: 40, baseMode: "custom", color: "#102030" }, backgroundImage: null, ...patch });

test("saved URL profiles apply to matching tabs, outrank defaults and retain per-tab temporary values", async () => {
  const f = await fixture(); await f.controller.setDefault(70);
  const saved = await f.controller.saveProfile(profileDraft());
  assert.equal(f.applied.get(1), 30); assert.equal(f.applied.get(2), 30);
  await f.controller.setOpacity(1, 45);
  assert.equal((await f.controller.getState(1)).opacity, 45);
  assert.equal((await f.controller.getState(2)).opacity, 30);
  assert.equal(f.store.getProfile(saved.profile.id).opacity, 30);
  f.openTabs.set(4, { id: 4, url: "https://example.org/" }); await f.controller.created(f.openTabs.get(4)); await f.controller.pageReady(4);
  assert.equal(f.applied.get(4), 30);
  f.openTabs.set(1, { id: 1, url: "https://example.org/other" }); await f.controller.pageReady(1);
  assert.equal(f.applied.get(1), 100);
});
test("global background changes do not overwrite a saved webpage snapshot", async () => {
  const f = await fixture(); await f.controller.saveProfile(profileDraft());
  await f.controller.setBackground(sampleBackground()); await f.controller.setBackgroundSettings({ color: "#ffffff", imageOpacity: 100 });
  assert.equal(f.backgrounds.get(1), null); assert.equal(f.settings.get(1).color, "#102030"); assert.equal(f.applied.get(1), 30);
  assert.equal(f.store.getBackground().id, "test-image");
});
test("current-source import captures effective settings and latest URL without saving anything", async () => {
  const f = await fixture(); await f.controller.saveProfile(profileDraft({ scope: "site", backgroundImage: sampleBackground() }));
  await f.controller.setOpacity(1, 42);
  f.openTabs.set(1, { id: 1, url: "https://example.org/latest?q=1#part" });
  const before = f.local.snapshot();
  const source = await f.controller.dispatch({ channel: CHANNEL, type: "IMPORT_PROFILE_SOURCE", tabId: 1 });
  assert.equal(source.profile.opacity, 42); assert.equal(source.profile.url, "https://example.org/latest?q=1");
  assert.equal(source.profile.backgroundSettings.color, "#102030");
  assert.equal(source.profile.backgroundImage.dataUrl, sampleBackground().dataUrl);
  assert.equal("popupTheme" in source.profile, false); assert.deepEqual(f.local.snapshot(), before);
  await assert.rejects(f.controller.importProfileSource(3), { code: "UNSUPPORTED_PAGE" });
  await assert.rejects(f.controller.importProfileSource(999), { code: "TAB_CLOSED" });
});
test("profile lists omit pixel data and unsupported tabs while individual edits retain the snapshot", async () => {
  const f = await fixture(); const saved = await f.controller.saveProfile(profileDraft({ backgroundImage: sampleBackground() }));
  const list = await f.controller.dispatch({ channel: CHANNEL, type: "GET_PROFILES" });
  assert.equal(list.profiles.length, 1); assert.ok(!JSON.stringify(list).includes("data:image"));
  const profile = await f.controller.dispatch({ channel: CHANNEL, type: "GET_PROFILE", id: saved.profile.id });
  assert.equal(profile.profile.backgroundImage.dataUrl, sampleBackground().dataUrl);
  const tabs = await f.controller.dispatch({ channel: CHANNEL, type: "GET_IMPORT_TABS" });
  assert.deepEqual(tabs.tabs.map(tab => tab.id), [1, 2]);
});
test("failed profile saves and deletions do not apply an unsaved appearance", async () => {
  const f = await fixture(); const saved = await f.controller.saveProfile(profileDraft());
  f.local.failSet(); await assert.rejects(f.controller.saveProfile(profileDraft({ id: saved.profile.id, opacity: 5 })), { code: "STORAGE_FAILED" });
  assert.equal(f.applied.get(1), 30);
  f.local.failSet(); await assert.rejects(f.controller.deleteProfile(saved.profile.id), { code: "STORAGE_FAILED" });
  assert.equal(f.applied.get(1), 30); assert.equal(f.store.getProfiles().length, 1);
  await f.controller.deleteProfile(saved.profile.id); assert.equal(f.applied.get(1), 100);
});
test("profile slider persistence failure rolls the page back to its effective profile opacity", async () => {
  const f = await fixture(); await f.controller.saveProfile(profileDraft()); f.session.failSet();
  await assert.rejects(f.controller.setOpacity(1, 66), { code: "STORAGE_FAILED" });
  assert.equal(f.applied.get(1), 30); assert.equal((await f.controller.getState(1)).opacity, 30);
});
