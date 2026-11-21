import test from "node:test";
import assert from "node:assert/strict";
import { normalizeProfileUrl, validateProfileDraft, matchProfile, profileKey, profileSummary, encodeProfileCatalog, decodeProfileCatalog, snapshotProfileImage, validProfileTab, MAX_PROFILES } from "../../extension/lib/url-profiles.js";
import { DEFAULT_BACKGROUND_SETTINGS } from "../../extension/lib/background-settings.js";
import { createStateStore } from "../../extension/lib/state-store.js";
import { memoryArea, sampleBackground } from "./helpers.js";

const draft = (patch = {}) => ({ name: "阅读", scope: "page", url: "https://example.com/read?q=1", opacity: 35,
  backgroundSettings: { ...DEFAULT_BACKGROUND_SETTINGS, baseMode: "custom", color: "#123456" }, backgroundImage: null, ...patch });
const saved = (patch = {}) => ({ ...draft(), id: "profile-1", revision: 1, ...patch });
async function fixture(localValues = {}, sessionValues = {}) {
  const local = memoryArea(localValues), session = memoryArea(sessionValues);
  const store = createStateStore({ local, session }); await store.load(); return { store, local, session };
}

test("URLs canonicalize host, default port and hash while preserving query and path distinctions", () => {
  assert.equal(normalizeProfileUrl(" HTTPS://Example.COM:443/read?q=1#part "), "https://example.com/read?q=1");
  assert.equal(normalizeProfileUrl("https://example.com/read?q=1#part", "site"), "https://example.com");
  assert.equal(normalizeProfileUrl("http://localhost:8080/x", "site"), "http://localhost:8080");
  assert.notEqual(normalizeProfileUrl("https://example.com/read?q=2"), normalizeProfileUrl("https://example.com/read?q=1"));
  assert.notEqual(normalizeProfileUrl("https://example.com/read/"), normalizeProfileUrl("https://example.com/read"));
});
test("URLs reject credentials, unsafe/protected schemes, missing protocols and invalid scopes", () => {
  for (const url of [null, {}, "example.com", "https://u:p@example.com/x", "chrome://settings", "file:///C:/a.html", "javascript:alert(1)",
    "data:text/html,x", "https://chromewebstore.google.com/detail/x", "https://chrome.google.com/webstore/detail/x", "https://" + "x".repeat(4096)]) {
    assert.throws(() => normalizeProfileUrl(url), { code: "INVALID_PROFILE" });
  }
  assert.throws(() => normalizeProfileUrl("https://example.com/" + "界".repeat(1500)), { code: "INVALID_PROFILE" });
  assert.throws(() => normalizeProfileUrl("https://example.com", "contains"), { code: "INVALID_PROFILE" });
});
test("exact pages outrank whole sites with strict scheme, host and port boundaries", () => {
  const site = saved({ id: "site", scope: "site", url: "https://example.com", opacity: 20 });
  const page = saved(); const all = [site, page];
  assert.equal(matchProfile(all, page.url + "#x"), page);
  assert.equal(matchProfile(all, "https://example.com/read?q=2"), site);
  for (const url of ["http://example.com/read", "https://example.com:444/read", "https://sub.example.com/read", "https://example.com.evil.test/read", "not a url"]) assert.equal(matchProfile(all, url), null);
  assert.equal(matchProfile([saved({ scope: "site", url: "https://chrome.google.com" })], "https://chrome.google.com/webstore/detail/x"), null);
});
test("profile drafts normalize validated settings and reject missing, unexpected or unsafe fields", () => {
  const value = validateProfileDraft(draft({ name: "  书房  ", backgroundSettings: { ...DEFAULT_BACKGROUND_SETTINGS, color: "#ABCDEF" } }));
  assert.equal(value.name, "书房"); assert.equal(value.backgroundSettings.color, "#abcdef");
  for (const patch of [{ scope: undefined }, { id: "bad id" }, { opacity: 101 }, { backgroundImage: undefined }, { name: "a\nb" }, { name: "x".repeat(121) },
    { popupTheme: "dark" }, { backgroundSettings: { ...DEFAULT_BACKGROUND_SETTINGS, mode: "image" } }]) {
    assert.throws(() => validateProfileDraft(draft(patch)));
  }
  for (const value of [null, [], "x"]) assert.throws(() => validateProfileDraft(value), { code: "INVALID_PROFILE" });
});
test("catalog pools identical image data and recovers records without exposing pixels in summaries", () => {
  const a = saved({ backgroundImage: sampleBackground() }), b = saved({ id: "profile-2", url: "https://example.com/other", backgroundImage: sampleBackground() });
  const catalog = encodeProfileCatalog([a, b]);
  assert.equal(catalog.images.length, 1);
  assert.deepEqual(decodeProfileCatalog(catalog), [a, b]);
  assert.ok(!JSON.stringify(profileSummary(a)).includes("data:image"));
  assert.equal(profileKey(a), "page:https://example.com/read?q=1");
});
test("corrupt and duplicate catalog records are skipped without discarding valid neighbors", () => {
  const catalog = encodeProfileCatalog([saved(), saved({ id: "p2", url: "https://example.com/b" })]);
  catalog.profiles.push({ ...catalog.profiles[0] }, { ...catalog.profiles[0], id: "invalid", imageIndex: 30 }, { ...catalog.profiles[0], id: "revision", revision: -1 });
  assert.equal(decodeProfileCatalog(catalog).length, 2);
  for (const value of [null, [], { version: 2 }, { version: 1, profiles: [], images: null }]) assert.deepEqual(decodeProfileCatalog(value), []);
});
test("image snapshot IDs are stable for equal pixels and change with different data", async () => {
  const a = await snapshotProfileImage(sampleBackground()), b = await snapshotProfileImage(sampleBackground({ id: "other" }));
  assert.equal(a.id, b.id); assert.match(a.id, /^[a-f0-9]{64}$/);
  assert.notEqual(a.id, (await snapshotProfileImage(sampleBackground({ dataUrl: "different data" }))).id);
  assert.equal(await snapshotProfileImage(null), null);
});
test("profile save, same-address upsert and deletion persist locally but not in session", async () => {
  const f = await fixture(); const first = await f.store.saveProfile(draft());
  const second = await f.store.saveProfile(draft({ opacity: 44, url: first.url + "#ignored" }));
  assert.equal(first.id, second.id); assert.equal(second.revision, 2); assert.equal(f.store.getProfiles().length, 1);
  assert.deepEqual(f.session.snapshot(), {});
  const fresh = createStateStore({ local: f.local, session: memoryArea() }); await fresh.load();
  assert.equal(fresh.getProfiles()[0].opacity, 44);
  await fresh.deleteProfile(first.id); assert.equal(fresh.getProfiles().length, 0);
  assert.deepEqual(f.local.snapshot().urlProfiles.images, []);
});
test("editing into another saved address is rejected without changing either profile", async () => {
  const f = await fixture(); const a = await f.store.saveProfile(draft()), b = await f.store.saveProfile(draft({ url: "https://example.com/b" }));
  await assert.rejects(f.store.saveProfile(draft({ id: a.id, url: b.url })), { code: "PROFILE_EXISTS" });
  assert.deepEqual(f.store.getProfiles(), [a, b]);
  await assert.rejects(f.store.saveProfile(draft({ id: "not-found" })), { code: "PROFILE_NOT_FOUND" });
});
test("profile persistence failures leave cached records, image assets and deletions unchanged", async () => {
  const f = await fixture(); const a = await f.store.saveProfile(draft({ backgroundImage: sampleBackground() }));
  const before = f.local.snapshot(); f.local.failSet();
  await assert.rejects(f.store.saveProfile(draft({ id: a.id, opacity: 5, backgroundImage: null })), { code: "STORAGE_FAILED" });
  assert.deepEqual(f.store.getProfile(a.id), a); assert.deepEqual(f.local.snapshot(), before);
  f.local.failSet(); await assert.rejects(f.store.deleteProfile(a.id), { code: "STORAGE_FAILED" });
  assert.deepEqual(f.store.getProfile(a.id), a); assert.deepEqual(f.local.snapshot(), before);
});
test("profile limits are enforced while updates to existing profiles remain available", async () => {
  const records = Array.from({ length: MAX_PROFILES }, (_, i) => saved({ id: "p" + i, url: "https://example.com/" + i }));
  const f = await fixture({ urlProfiles: encodeProfileCatalog(records) });
  await assert.rejects(f.store.saveProfile(draft({ url: "https://example.com/extra" })), { code: "PROFILE_LIMIT" });
  await f.store.saveProfile(draft({ id: "p0", url: records[0].url, opacity: 60 }));
  assert.equal(f.store.getProfile("p0").opacity, 60);
});
test("profile resolution outranks snapshots but never leaks its opacity into unmatched URLs", async () => {
  const f = await fixture({ defaultOpacity: 80 }); await f.store.setTab(1, 65);
  const profile = await f.store.saveProfile(draft());
  assert.equal((await f.store.resolvePage(1, profile.url)).opacity, 35);
  await f.store.setPageOpacity(1, profile.url, 47);
  assert.equal((await f.store.resolvePage(1, profile.url + "#part")).opacity, 47);
  assert.equal((await f.store.resolvePage(2, profile.url)).opacity, 35);
  assert.equal((await f.store.resolvePage(1, "https://other.example/x")).opacity, 65);
  assert.equal((await f.store.resolvePage(1, profile.url)).opacity, 35);
  assert.equal(f.store.getProfile(profile.id).opacity, 35);
});
test("profile revisions reset temporary overrides, and deletion falls back to a whole-site profile", async () => {
  const f = await fixture(); const site = await f.store.saveProfile(draft({ scope: "site", opacity: 20 }));
  const page = await f.store.saveProfile(draft()); await f.store.setPageOpacity(1, page.url, 60);
  await f.store.saveProfile(draft({ id: page.id, opacity: 43 }));
  assert.equal((await f.store.resolvePage(1, page.url)).opacity, 43);
  await f.store.deleteProfile(page.id);
  assert.equal((await f.store.resolvePage(1, page.url)).profile.id, site.id);
  assert.equal((await f.store.resolvePage(1, page.url)).opacity, 20);
});
test("per-tab profile overrides survive worker recreation but not a fresh browser session", async () => {
  const f = await fixture({ defaultOpacity: 75 }); const p = await f.store.saveProfile(draft());
  await f.store.setPageOpacity(1, p.url, 49);
  const worker = createStateStore({ local: f.local, session: f.session }); await worker.load();
  assert.equal((await worker.resolvePage(1, p.url)).opacity, 49);
  const browser = createStateStore({ local: f.local, session: memoryArea() }); await browser.load();
  assert.equal((await browser.resolvePage(1, p.url)).opacity, 35);
  assert.equal((await browser.resolvePage(2, "https://unmatched.example")).opacity, 75);
});
test("profile snapshot does not follow later global image, base or default changes", async () => {
  const f = await fixture(); const p = await f.store.saveProfile(draft({ backgroundImage: sampleBackground() }));
  await f.store.setBackground(null); await f.store.setBackgroundSettings({ color: "#ffffff" }); await f.store.setDefault(99);
  const resolved = await f.store.resolvePage(1, p.url);
  assert.equal(resolved.opacity, 35); assert.equal(resolved.backgroundSettings.color, "#123456");
  assert.equal(resolved.backgroundImage.dataUrl, sampleBackground().dataUrl);
});
test("failed session override write preserves actual prior profile selection", async () => {
  const f = await fixture(); const p = await f.store.saveProfile(draft()); await f.store.resolvePage(1, p.url);
  f.session.failSet(); await assert.rejects(f.store.setPageOpacity(1, p.url, 50), { code: "STORAGE_FAILED" });
  assert.equal((await f.store.resolvePage(1, p.url)).opacity, 35);
});
test("tab closing, replacement and pruning clean both snapshot and profile-session keys", async () => {
  const f = await fixture(); const p = await f.store.saveProfile(draft()); await f.store.setPageOpacity(1, p.url, 55);
  await f.store.replaceTab(2, 1); assert.equal((await f.store.resolvePage(2, p.url)).opacity, 55);
  assert.equal("profileTab:1" in f.session.snapshot(), false);
  await f.store.resolvePage(3, p.url); await f.store.prune([2]);
  assert.equal("profileTab:3" in f.session.snapshot(), false);
  await f.store.removeTab(2); assert.deepEqual(f.session.snapshot(), {});
});
test("corrupt profile session metadata cannot inject an opacity or discard valid default settings", async () => {
  assert.equal(validProfileTab({ profileId: "p", revision: 1, opacity: 0 }), true);
  for (const value of [null, {}, { profileId: "bad id", revision: 1, opacity: 20 }, { profileId: "p", revision: 1, opacity: 101 }]) assert.equal(validProfileTab(value), false);
  const f = await fixture({ defaultOpacity: 45, urlProfiles: { version: 99 } }, { "profileTab:1": { profileId: "p", revision: 1, opacity: "30" } });
  assert.equal((await f.store.resolvePage(1, "https://example.com")).opacity, 45);
  assert.deepEqual(f.store.getProfiles(), []);
});

test("deduplicated snapshot images retain each configuration's own local file label", () => {
  const a = saved({ backgroundImage: sampleBackground({ name: "first.png" }) });
  const b = saved({ id: "p2", url: "https://example.com/b", backgroundImage: sampleBackground({ name: "second.png" }) });
  const catalog = encodeProfileCatalog([a, b]);
  assert.equal(catalog.images.length, 1);
  const restored = decodeProfileCatalog(catalog);
  assert.equal(restored[0].backgroundImage.name, "first.png");
  assert.equal(restored[1].backgroundImage.name, "second.png");
});
