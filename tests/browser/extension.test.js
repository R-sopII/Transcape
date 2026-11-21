import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startFixtureServer } from "./fixture-server.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const extension = path.join(root, "extension");
const cache = path.join(root, ".cache");
const artifacts = path.join(root, "tests/artifacts");
process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(cache, "browsers");
const { chromium } = await import("playwright");
let context, controlPage, profile, extensionId, server;
let sequence = 0;
const pageErrors = [];

async function launch() {
  context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    viewport: { width: 1280, height: 820 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, "--no-first-run", "--no-default-browser-check"],
  });
  context.on("page", (page) => page.on("pageerror", (error) => pageErrors.push(error.message)));
  // Enable developer mode through Chrome's own settings, as a user would.
  // This affects only the disposable test profile, not the user's Chrome.
  const manager = await context.newPage();
  await manager.goto("chrome://extensions");
  await manager.evaluate(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
  const configuration = await manager.evaluate(() => chrome.developerPrivate.getProfileConfiguration());
  assert.equal(configuration.inDeveloperMode, true);
  await manager.close();
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker", { timeout: 15000 });
  extensionId = new URL(worker.url()).host;
  controlPage = await context.newPage();
  await controlPage.goto(`chrome-extension://${extensionId}/popup.html`);
  await controlPage.locator("#default-range").waitFor();
  await controlPage.waitForFunction(() => !document.getElementById("default-range").disabled);
}

async function api(type, extra = {}) {
  const result = await controlPage.evaluate(async ({ type, extra }) => {
    return chrome.runtime.sendMessage({ channel: "chrome-page-opacity/v1", type, ...extra });
  }, { type, extra });
  assert.equal(result?.ok, true, JSON.stringify(result));
  return result.state;
}

async function reloadExtension() {
  const old = controlPage;
  await old.evaluate(() => chrome.runtime.reload()).catch(() => {});
  // Chrome can invalidate an active extension tab without closing the tab itself.
  if (!old.isClosed()) await old.close();
  controlPage = await context.newPage();
  await waitUntil(async () => {
    try {
      await controlPage.goto("chrome-extension://" + extensionId + "/popup.html");
      return await controlPage.evaluate(() => Boolean(chrome.runtime?.id && chrome.runtime?.sendMessage));
    }
    catch { return false; }
  }, Boolean, "reloaded extension page available");
  await controlPage.waitForFunction(() => !document.getElementById("default-range").disabled && !document.getElementById("popup-theme").disabled);
}

async function tabList() { return controlPage.evaluate(() => chrome.tabs.query({})); }

async function newPage(pathname = "/page", { exactUrl = false } = {}) {
  const existing = new Set((await tabList()).map((tab) => tab.id));
  const page = await context.newPage();
  const url = exactUrl ? pathname : `${server.origin}${pathname}${pathname.includes("?") ? "&" : "?"}case=${++sequence}`;
  if (url !== "about:blank") await page.goto(url);
  const tab = (await tabList()).find((tab) => !existing.has(tab.id));
  assert.ok(tab, "new tab must have a Chrome tab ID");
  return { page, tabId: tab.id, url };
}

async function expectOpacity(page, value) {
  await page.waitForFunction((expected) => {
    const backdrop = [...document.documentElement.children].some((node) => node.localName.startsWith("cpo-backdrop-"));
    const node = backdrop ? document.body : document.documentElement;
    return Math.abs(Number(getComputedStyle(node).opacity) - expected) < .0001;
  }, value, { timeout: 10000 });
}

async function waitUntil(operation, predicate, label = "condition") {
  const end = Date.now() + 10000;
  while (Date.now() < end) {
    const result = await operation();
    if (predicate(result)) return result;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.fail(`Timed out waiting for ${label}`);
}

before(async () => {
  await mkdir(cache, { recursive: true });
  await mkdir(artifacts, { recursive: true });
  profile = await mkdtemp(path.join(cache, "browser-profile-"));
  server = await startFixtureServer();
  await launch();
}, { timeout: 60000 });

beforeEach(async () => {
  for (const page of context.pages()) if (page !== controlPage) await page.close();
  for (const profile of (await api("GET_PROFILES")).profiles) await api("DELETE_PROFILE", { id: profile.id });
  await controlPage.emulateMedia({ colorScheme: "light" });
  await api("SET_THEME", { theme: "system" });
  await api("SET_DEFAULT", { opacity: 100 });
  await api("CLEAR_BACKGROUND");
  await api("SET_BACKGROUND_SETTINGS", { settings: { imageEnabled: true, baseMode: "custom", imageOpacity: 100, color: "#ffffff" } });
});

after(async () => {
  if (context) await context.close();
  if (server) await server.close();
  if (profile) {
    // Delete only the test-created profile within this project's cache.
    assert.equal(path.dirname(path.resolve(profile)), path.resolve(cache));
    assert.ok(path.basename(profile).startsWith("browser-profile-"));
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("new tabs start at 100 and the extension adds no DOM wrappers", async () => {
  const { page, tabId } = await newPage();
  const state = await api("GET_STATE", { tabId });
  assert.equal(state.opacity, 100);
  assert.equal(state.supported, true);
  await expectOpacity(page, 1);
  assert.equal(await page.locator("body > main").count(), 1);
});

test("identical URLs can have independent opacities", async () => {
  const url = `${server.origin}/page?same-url=true`;
  const a = await newPage(url, { exactUrl: true });
  const b = await newPage(url, { exactUrl: true });
  await api("SET_OPACITY", { tabId: a.tabId, opacity: 40 });
  await api("SET_OPACITY", { tabId: b.tabId, opacity: 80 });
  await expectOpacity(a.page, .4);
  await expectOpacity(b.page, .8);
  assert.equal((await api("GET_STATE", { tabId: a.tabId })).opacity, 40);
});

test("default changes affect only future tabs and snapshot even an about:blank tab", async () => {
  const old = await newPage();
  await api("SET_DEFAULT", { opacity: 30 });
  const blank = await newPage("about:blank", { exactUrl: true });
  assert.equal((await api("GET_STATE", { tabId: blank.tabId })).opacity, 30);
  await api("SET_DEFAULT", { opacity: 65 });
  await blank.page.goto(`${server.origin}/page?blank-snapshot`);
  await expectOpacity(blank.page, .3);
  await expectOpacity(old.page, 1);
  const fresh = await newPage();
  await expectOpacity(fresh.page, .65);
  await api("SET_OPACITY", { tabId: old.tabId, opacity: 20 });
  assert.equal((await api("GET_STATE", { tabId: fresh.tabId })).defaultOpacity, 65);
});

test("refresh, same-tab navigation, back and forward retain the per-tab value", async () => {
  const { page, tabId } = await newPage();
  await api("SET_OPACITY", { tabId, opacity: 47 });
  await page.reload();
  await expectOpacity(page, .47);
  await page.goto(`${server.origin}/other?navigation`);
  await expectOpacity(page, .47);
  await page.goBack();
  await expectOpacity(page, .47);
  await page.goForward();
  await expectOpacity(page, .47);
});

test("closing a tab cleans its session key and reopening the URL uses the new default", async () => {
  const old = await newPage();
  await api("SET_OPACITY", { tabId: old.tabId, opacity: 11 });
  await api("SET_DEFAULT", { opacity: 62 });
  await old.page.close();
  await waitUntil(() => controlPage.evaluate(() => chrome.storage.session.get(null)), (data) => !(`tab:${old.tabId}` in data), "closed tab cleanup");
  const reopened = await newPage(old.url, { exactUrl: true });
  await expectOpacity(reopened.page, .62);
});

test("duplicate tabs use the default instead of copying the original override", async () => {
  const original = await newPage();
  await api("SET_OPACITY", { tabId: original.tabId, opacity: 12 });
  await api("SET_DEFAULT", { opacity: 58 });
  const pageEvent = context.waitForEvent("page");
  const duplicateId = await controlPage.evaluate(async (id) => (await chrome.tabs.duplicate(id)).id, original.tabId);
  const duplicatePage = await pageEvent;
  await duplicatePage.waitForLoadState();
  await expectOpacity(duplicatePage, .58);
  assert.equal((await api("GET_STATE", { tabId: duplicateId })).opacity, 58);
  await expectOpacity(original.page, .12);
});

test("0 is recoverable; 100 removes owned styles and preserves site opacity", async () => {
  const { page, tabId } = await newPage("/site-opacity");
  await expectOpacity(page, .73);
  const originalStyle = await page.locator("html").evaluate((node) => node.style.cssText);
  await api("SET_OPACITY", { tabId, opacity: 0 });
  await expectOpacity(page, 0);
  await api("SET_OPACITY", { tabId, opacity: 100 });
  await expectOpacity(page, .73);
  assert.equal(await page.locator("html").evaluate((node) => node.style.cssText), originalStyle);
  assert.equal(await page.locator(`html[data-cpo-${extensionId}]`).count(), 0);
});

test("dynamic content, forms and nested iframes are not processed twice", async () => {
  const { page, tabId } = await newPage();
  await api("SET_OPACITY", { tabId, opacity: 50 });
  await expectOpacity(page, .5);
  await page.locator("#counter").click();
  assert.equal(await page.locator("#counter").textContent(), "Clicked");
  await page.locator("#note").fill("still editable");
  assert.equal(await page.locator("#note").inputValue(), "still editable");
  await page.locator("#add").click();
  assert.equal(await page.locator(".dynamic").count(), 1);
  for (const frame of page.frames().filter((frame) => frame !== page.mainFrame())) {
    assert.equal(await frame.evaluate(() => getComputedStyle(document.documentElement).opacity), "1");
  }
  await page.screenshot({ path: path.join(artifacts, "page-50-percent.png"), fullPage: true });
});

test("playing video and scrolling remain functional while the root is faded", async () => {
  const { page, tabId } = await newPage();
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 90;
    const painter = canvas.getContext("2d");
    let tick = 0;
    const paint = () => {
      painter.fillStyle = ++tick % 2 ? "#3e789c" : "#89b2a7";
      painter.fillRect(0, 0, 160, 90);
    };
    paint();
    setInterval(paint, 100);
    const video = document.createElement("video");
    video.id = "fixture-video";
    video.muted = true;
    video.playsInline = true;
    video.srcObject = canvas.captureStream(10);
    document.querySelector("main").append(video);
    await video.play();
    document.body.style.minHeight = "2200px";
  });
  await api("SET_OPACITY", { tabId, opacity: 45 });
  await expectOpacity(page, .45);
  const video = page.locator("#fixture-video");
  assert.equal(await video.evaluate((node) => node.paused), false);
  assert.ok(await video.evaluate((node) => node.readyState >= 2));
  await page.evaluate(() => window.scrollTo(0, 600));
  assert.equal(await page.evaluate(() => window.scrollY), 600);
});

test("root style replacement and restrictive CSP do not break the extension", async () => {
  const { page, tabId } = await newPage("/csp");
  await api("SET_OPACITY", { tabId, opacity: 35 });
  await expectOpacity(page, .35);
  await page.evaluate(() => { document.documentElement.style.cssText = "opacity: 0.7 !important; color: red;"; });
  await expectOpacity(page, .35);
  await api("SET_OPACITY", { tabId, opacity: 100 });
  await expectOpacity(page, .7);
  assert.equal(await page.locator("html").evaluate((node) => node.style.color), "red");
});

test("protected and non-HTML pages report unsupported but default controls still work", async () => {
  const protectedTab = await newPage("chrome://version", { exactUrl: true });
  const state = await api("GET_STATE", { tabId: protectedTab.tabId });
  assert.equal(state.supported, false);
  assert.ok(state.reason);
  await api("SET_DEFAULT", { opacity: 55 });
  const nonHtml = await newPage("/non-html");
  assert.equal((await api("GET_STATE", { tabId: nonHtml.tabId })).supported, false);
  const ordinary = await newPage();
  await expectOpacity(ordinary.page, .55);
});

test("popup sliders, save button and reset operate on the captured active tab", async () => {
  const target = await newPage();
  await target.page.bringToFront();
  await controlPage.reload();
  await controlPage.waitForFunction(() => !document.getElementById("current-controls").disabled);
  await controlPage.locator("#current-range").evaluate((input) => {
    input.value = "45";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expectOpacity(target.page, .45);
  await controlPage.locator("#default-range").evaluate((input) => { input.value = "60"; input.dispatchEvent(new Event("input", { bubbles: true })); });
  await controlPage.locator("#save-default").click();
  await waitUntil(() => api("GET_STATE", { tabId: target.tabId }), (state) => state.defaultOpacity === 60, "saved default");
  await expectOpacity(target.page, .45);
  await controlPage.locator("body").screenshot({ path: path.join(artifacts, "popup.png") });
  await controlPage.locator("#reset-current").click();
  await expectOpacity(target.page, 1);
  const next = await newPage();
  await expectOpacity(next.page, .6);
});

test("popup disables unsupported page controls but can still save defaults", async () => {
  const target = await newPage("chrome://version", { exactUrl: true });
  await target.page.bringToFront();
  await controlPage.reload();
  await controlPage.waitForFunction(() => !document.getElementById("default-range").disabled);
  assert.equal(await controlPage.locator("#current-range").isDisabled(), true);
  assert.equal(await controlPage.locator("#unsupported").isVisible(), true);
  await controlPage.locator("#default-range").evaluate((input) => {
    input.value = "70";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await controlPage.locator("#save-default").click();
  await waitUntil(() => api("GET_STATE", { tabId: target.tabId }), (state) => state.defaultOpacity === 70, "unsupported-page default save");
});

test("rapid slider changes dispatch the final value before the popup closes", async () => {
  const target = await newPage();
  const popup = await context.newPage();
  await target.page.bringToFront();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup.waitForFunction(() => !document.getElementById("current-controls").disabled);
  await popup.locator("#current-range").evaluate((input) => {
    for (const value of [90, 65, 25, 0]) { input.value = String(value); input.dispatchEvent(new Event("input", { bubbles: true })); }
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await popup.close();
  await expectOpacity(target.page, 0);
  assert.equal((await api("GET_STATE", { tabId: target.tabId })).opacity, 0);
});


async function makeBackground(color = "rgb(220, 40, 60)", width = 80, height = 60) {
  return controlPage.evaluate(({ color, width, height }) => {
    const canvas = document.createElement("canvas");
    canvas.width = width; canvas.height = height;
    const drawing = canvas.getContext("2d");
    drawing.fillStyle = color; drawing.fillRect(0, 0, width, height);
    const dataUrl = canvas.toDataURL("image/png");
    return { id: crypto.randomUUID(), dataUrl, width, height,
      bytes: atob(dataUrl.split(",")[1]).length, name: "local-test.png" };
  }, { color, width, height });
}

async function expectBackdrop(page, value) {
  await page.waitForFunction((expected) => {
    const root = document.documentElement;
    return getComputedStyle(root).opacity === "1" &&
      Math.abs(Number(getComputedStyle(document.body).opacity) - expected) < .0001 &&
      [...root.children].some((node) => node.localName.startsWith("cpo-backdrop-"));
  }, value, { timeout: 10000 });
}

async function pixelAt(page, x = 10, y = 10) {
  const png = await page.screenshot({ clip: { x, y, width: 1, height: 1 } });
  return controlPage.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const drawing = canvas.getContext("2d");
    drawing.drawImage(bitmap, 0, 0);
    bitmap.close();
    return [...drawing.getImageData(0, 0, 1, 1).data];
  }, png.toString("base64"));
}

async function openCurrentPopup(target) {
  await target.page.bringToFront();
  await controlPage.reload();
  await controlPage.waitForFunction(() => !document.getElementById("background-file").disabled);
}

async function saveUrlProfile(url, patch = {}) {
  const { backgroundImage, backgroundSettings } = await api("GET_BACKGROUND");
  return (await api("SAVE_PROFILE", { profile: { name: "网址测试", scope: "page", url, opacity: 35, backgroundImage, backgroundSettings, ...patch } })).profile;
}
async function openProfileManager(target) {
  await openCurrentPopup(target);
  const created = context.waitForEvent("page");
  await controlPage.locator("#open-configuration").click();
  const manager = await created;
  await manager.waitForLoadState();
  await manager.waitForFunction(() => !document.getElementById("profile-fields").disabled);
  return manager;
}
async function waitProfileCount(count) { return waitUntil(() => api("GET_PROFILES"), state => state.profiles.length === count); }

async function uploadImage(image, name = "local-test.png") {
  await controlPage.locator("#background-file").setInputFiles({ name, mimeType: "image/png", buffer: Buffer.from(image.dataUrl.split(",")[1], "base64") });
  await controlPage.waitForFunction(() => !document.getElementById("background-file").disabled);
}

test("background stays opaque below faded content, is fixed on scroll, and reset restores original site styles", async () => {
  const target = await newPage();
  const image = await makeBackground();
  await api("SET_BACKGROUND", { backgroundImage: image });
  assert.equal(await target.page.locator(`cpo-backdrop-${extensionId}`).count(), 0);
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 0 });
  await expectBackdrop(target.page, 0);
  assert.deepEqual(await pixelAt(target.page), [220, 40, 60, 255]);
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 50 });
  await expectBackdrop(target.page, .5);
  const mixed = await pixelAt(target.page);
  assert.ok(Math.abs(mixed[0] - 231) <= 2 && Math.abs(mixed[1] - 143) <= 2 && Math.abs(mixed[2] - 155) <= 2, JSON.stringify(mixed));
  await target.page.screenshot({ path: path.join(artifacts, "page-background-50-percent.png") });
  await target.page.evaluate(() => {
    document.body.style.minHeight = "2400px";
    document.documentElement.style.setProperty("background", "rgb(12, 24, 36)", "important");
    document.body.style.setProperty("opacity", "0.67", "important");
    window.scrollTo(0, 1000);
  });
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 0 });
  assert.deepEqual(await pixelAt(target.page), [220, 40, 60, 255]);
  const exposed = await target.page.evaluate((id) => {
    const host = document.querySelector(`cpo-backdrop-${id}`);
    return { closed: host.shadowRoot === null, canvas: document.querySelector("canvas") !== null,
      sourceVisible: document.documentElement.outerHTML.includes("data:image/") || document.documentElement.outerHTML.includes("local-test.png"),
      wrapped: document.querySelector("body > main") === null };
  }, extensionId);
  assert.deepEqual(exposed, { closed: true, canvas: false, sourceVisible: false, wrapped: false });
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 100 });
  await expectOpacity(target.page, 1);
  assert.equal(await target.page.locator("body").evaluate((node) => getComputedStyle(node).opacity), "0.67");
  assert.equal(await target.page.locator("html").evaluate((node) => getComputedStyle(node).backgroundColor), "rgb(12, 24, 36)");
  assert.equal(await target.page.locator(`cpo-backdrop-${extensionId}`).count(), 0);
});

test("popup imports, resizes, previews, replaces and clears an image only in local storage", async () => {
  const a = await newPage();
  const b = await newPage(a.url, { exactUrl: true });
  await api("SET_OPACITY", { tabId: a.tabId, opacity: 25 });
  await api("SET_OPACITY", { tabId: b.tabId, opacity: 65 });
  await api("SET_DEFAULT", { opacity: 45 });
  await openCurrentPopup(a);
  const source = await makeBackground("#487da3", 2560, 900);
  // Enlarge the input inside the extension page to exercise downsampling.
  const large = await controlPage.evaluate(() => {
    const canvas = document.createElement("canvas"); canvas.width = 3000; canvas.height = 1000;
    canvas.getContext("2d").fillRect(0, 0, 3000, 1000);
    return canvas.toDataURL("image/png");
  });
  await uploadImage({ dataUrl: large }, "my-local-background.png");
  const stored = (await api("GET_BACKGROUND")).backgroundImage;
  assert.ok(stored.dataUrl.startsWith("data:image/webp;base64,"));
  assert.equal(stored.width, 2560);
  assert.equal(stored.height, 853);
  assert.equal(stored.name, "my-local-background.png");
  assert.ok(stored.bytes <= 2 * 1024 * 1024);
  await expectBackdrop(a.page, .25);
  await expectBackdrop(b.page, .65);
  assert.equal((await api("GET_STATE", { tabId: a.tabId })).defaultOpacity, 45);
  const areas = await controlPage.evaluate(async () => ({ local: await chrome.storage.local.get(null), session: await chrome.storage.session.get(null), sync: await chrome.storage.sync.get(null) }));
  assert.equal(areas.local.backgroundImage.id, stored.id);
  assert.ok(!JSON.stringify(areas.session).includes("data:image"));
  assert.deepEqual(areas.sync, {});
  await openCurrentPopup(a);
  assert.equal(await controlPage.locator("#background-image").getAttribute("src"), stored.dataUrl);
  assert.equal(await controlPage.locator("#upload-background").textContent(), "更换图片");
  await uploadImage(source, "replacement.png");
  const replaced = (await api("GET_BACKGROUND")).backgroundImage;
  assert.notEqual(replaced.id, stored.id);
  assert.equal(replaced.name, "replacement.png");
  // Match Chrome's popup size and verify the added controls remain reachable by scrolling.
  const previousViewport = controlPage.viewportSize();
  await controlPage.setViewportSize({ width: 366, height: 600 });
  await controlPage.evaluate(() => { document.body.scrollTop = 0; window.scrollTo(0, 0); });
  await controlPage.screenshot({ path: path.join(artifacts, "popup-background.png") });
  await controlPage.locator("#upload-background").scrollIntoViewIfNeeded();
  const layout = await controlPage.evaluate(() => {
    const button = document.getElementById("upload-background").getBoundingClientRect();
    const clear = document.getElementById("clear-background").getBoundingClientRect();
    const status = document.getElementById("status").getBoundingClientRect();
    return { horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
      controlsVisible: button.top >= 0 && clear.bottom <= innerHeight,
      statusPresent: Boolean(status) };
  });
  assert.deepEqual(layout, { horizontalOverflow: false, controlsVisible: true, statusPresent: true });
  await controlPage.screenshot({ path: path.join(artifacts, "popup-background-controls.png") });
  await controlPage.setViewportSize(previousViewport);
  await controlPage.locator("#clear-background").click();
  await controlPage.waitForFunction(() => document.getElementById("background-image").hidden && !document.getElementById("background-file").disabled);
  assert.equal((await api("GET_BACKGROUND")).backgroundImage, null);
  await expectOpacity(a.page, .25);
  await expectOpacity(b.page, .65);
  const local = await controlPage.evaluate(() => chrome.storage.local.get(null));
  assert.equal("backgroundImage" in local, false);
  assert.equal(await controlPage.locator("#clear-background").isDisabled(), true);
});

test("transparent PNG retains alpha locally and composites over the white backdrop", async () => {
  const target = await newPage();
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 0 });
  await openCurrentPopup(target);
  const source = await controlPage.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 120; canvas.height = 80;
    const drawing = canvas.getContext("2d");
    drawing.fillStyle = "rgba(20, 80, 200, 0.5)";
    drawing.fillRect(60, 0, 60, 80);
    return { dataUrl: canvas.toDataURL("image/png") };
  });
  await uploadImage(source, "transparent-background.png");
  await expectBackdrop(target.page, 0);
  const stored = (await api("GET_BACKGROUND")).backgroundImage;
  const alphas = await controlPage.evaluate(async (image) => {
    const binary = Uint8Array.from(atob(image.dataUrl.split(",")[1]), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([binary], { type: "image/webp" }));
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width; canvas.height = bitmap.height;
    const drawing = canvas.getContext("2d");
    drawing.drawImage(bitmap, 0, 0);
    bitmap.close();
    return [drawing.getImageData(10, 40, 1, 1).data[3], drawing.getImageData(100, 40, 1, 1).data[3]];
  }, stored);
  assert.deepEqual(alphas, [0, 128]);
  assert.deepEqual(await pixelAt(target.page, 50, 410), [255, 255, 255, 255]);
  const translucent = await pixelAt(target.page, 1200, 410);
  assert.ok(Math.abs(translucent[0] - 137) <= 3 && Math.abs(translucent[1] - 167) <= 3 && Math.abs(translucent[2] - 227) <= 3,
    JSON.stringify(translucent));
  await api("SET_BACKGROUND_SETTINGS", { settings: { imageOpacity: 50 } });
  const furtherFaded = await pixelAt(target.page, 1200, 410);
  assert.ok(Math.abs(furtherFaded[0] - 196) <= 3 && Math.abs(furtherFaded[1] - 211) <= 3 && Math.abs(furtherFaded[2] - 241) <= 3, JSON.stringify(furtherFaded));
  await api("SET_BACKGROUND_SETTINGS", { settings: { imageOpacity: 100 } });
  await target.page.screenshot({ path: path.join(artifacts, "page-transparent-background.png") });
  // Clearing the image leaves the independently configured base layer.
  await api("CLEAR_BACKGROUND");
  await expectOpacity(target.page, 0);
});

test("JPEG and WebP uploads are decoded and re-encoded as static local pixels", async () => {
  const target = await newPage();
  await openCurrentPopup(target);
  for (const mimeType of ["image/jpeg", "image/webp"]) {
    const source = await controlPage.evaluate((type) => {
      const canvas = document.createElement("canvas"); canvas.width = 40; canvas.height = 30;
      const drawing = canvas.getContext("2d"); drawing.fillStyle = "#aacc88"; drawing.fillRect(0, 0, 40, 30);
      return canvas.toDataURL(type);
    }, mimeType);
    const name = mimeType === "image/jpeg" ? "photo.jpg" : "picture.webp";
    await controlPage.locator("#background-file").setInputFiles({ name, mimeType, buffer: Buffer.from(source.split(",")[1], "base64") });
    await controlPage.waitForFunction(() => !document.getElementById("background-file").disabled);
    const stored = (await api("GET_BACKGROUND")).backgroundImage;
    assert.equal(stored.name, name);
    assert.equal(stored.width, 40);
    assert.equal(stored.height, 30);
    assert.ok(stored.dataUrl.startsWith("data:image/webp;base64,"));
    assert.equal(await controlPage.locator("#status").getAttribute("data-tone"), "success");
  }
});

test("local backdrop works with restrictive CSP, repairs removed layers and replaced roots, and preserves interaction", async () => {
  const target = await newPage("/csp");
  await target.page.evaluate(() => {
    window.imageCspViolations = [];
    document.addEventListener("securitypolicyviolation", (e) => window.imageCspViolations.push(e.violatedDirective));
  });
  await api("SET_BACKGROUND", { backgroundImage: await makeBackground() });
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 40 });
  await expectBackdrop(target.page, .4);
  await target.page.locator("#counter").click();
  await target.page.locator("#note").fill("still editable");
  assert.equal(await target.page.locator("#counter").textContent(), "Clicked");
  await target.page.evaluate((id) => {
    document.querySelector(`cpo-backdrop-${id}`).remove();
    document.documentElement.style.cssText = "color:red";
  }, extensionId);
  await expectBackdrop(target.page, .4);
  assert.equal(await target.page.locator(`cpo-backdrop-${extensionId}`).count(), 1);
  await target.page.evaluate(() => document.replaceChild(document.documentElement.cloneNode(true), document.documentElement));
  await expectBackdrop(target.page, .4);
  assert.equal(await target.page.locator(`cpo-backdrop-${extensionId}`).count(), 1);
  await api("SET_BACKGROUND_SETTINGS", { settings: { imageEnabled: false, baseMode: "custom", color: "#224466" } });
  await expectBackdrop(target.page, .4);
  await target.page.locator("#note").fill("color stays interactive");
  assert.deepEqual(await target.page.evaluate(() => window.imageCspViolations), []);
  await api("CLEAR_BACKGROUND");
  await api("SET_BACKGROUND_SETTINGS", { settings: { imageEnabled: true, baseMode: "custom" } });
  await expectOpacity(target.page, .4);
});

test("invalid or oversized uploads keep the last image and remain recoverable", async () => {
  const target = await newPage();
  await api("SET_BACKGROUND", { backgroundImage: await makeBackground() });
  await openCurrentPopup(target);
  const first = (await api("GET_BACKGROUND")).backgroundImage;
  for (const file of [
    { name: "bad.svg", mimeType: "image/svg+xml", buffer: Buffer.from('<svg onload="alert(1)"></svg>') },
    { name: "fake.png", mimeType: "image/png", buffer: Buffer.from("not really a picture") },
    { name: "large.png", mimeType: "image/png", buffer: Buffer.alloc(10 * 1024 * 1024 + 1) },
  ]) {
    await controlPage.locator("#background-file").setInputFiles(file);
    await controlPage.waitForFunction(() => !document.getElementById("background-file").disabled);
    assert.equal(await controlPage.locator("#status").getAttribute("data-tone"), "error");
    assert.equal((await api("GET_BACKGROUND")).backgroundImage.id, first.id);
  }
  await uploadImage(await makeBackground("#aabbcc"));
  assert.notEqual((await api("GET_BACKGROUND")).backgroundImage.id, first.id);
});

test("protected-page popup can manage backgrounds and new tabs combine it with their default", async () => {
  const target = await newPage("chrome://version", { exactUrl: true });
  await openCurrentPopup(target);
  assert.equal(await controlPage.locator("#current-range").isDisabled(), true);
  await uploadImage(await makeBackground());
  assert.ok((await api("GET_BACKGROUND")).backgroundImage);
  await api("SET_DEFAULT", { opacity: 55 });
  const next = await newPage();
  await expectBackdrop(next.page, .55);
  await next.page.reload();
  await expectBackdrop(next.page, .55);
  await next.page.goto(server.origin + "/page?background-navigation");
  await expectBackdrop(next.page, .55);
});

test("image import and rendering make no network requests and page scripts cannot directly read image storage", async () => {
  const target = await newPage();
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 35 });
  await openCurrentPopup(target);
  const requests = [];
  const listen = (request) => requests.push(request.url());
  context.on("request", listen);
  await uploadImage(await makeBackground());
  await expectBackdrop(target.page, .35);
  await api("SET_BACKGROUND_SETTINGS", { settings: { imageOpacity: 25 } });
  await api("SET_BACKGROUND_SETTINGS", { settings: { imageEnabled: false, baseMode: "custom", color: "#765432" } });
  await api("SET_BACKGROUND_SETTINGS", { settings: { imageEnabled: true, baseMode: "custom" } });
  await api("SET_BACKGROUND_SETTINGS", { settings: { baseMode: "system" } });
  await target.page.emulateMedia({ colorScheme: "dark" });
  await api("SET_THEME", { theme: "dark" });
  await api("SET_THEME", { theme: "light" });
  context.off("request", listen);
  assert.deepEqual(requests, []);
  const storage = await controlPage.evaluate(async (tabId) => {
    const [result] = await chrome.scripting.executeScript({ target: { tabId }, func: async () => {
      try { await chrome.storage.local.get("backgroundImage"); return "allowed"; }
      catch { return "denied"; }
    } });
    return result.result;
  }, target.tabId);
  assert.equal(storage, "denied");
});


test("image opacity is independent, uses white underlay at zero, and does not rebuild the layer or rewrite pixels", async () => {
  const target = await newPage();
  const other = await newPage(target.url, { exactUrl: true });
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 0 });
  await api("SET_OPACITY", { tabId: other.tabId, opacity: 65 });
  const image = await makeBackground();
  await api("SET_BACKGROUND", { backgroundImage: image });
  await target.page.evaluate((id) => { window.savedBackdrop = document.querySelector(`cpo-backdrop-${id}`); }, extensionId);
  await api("SET_BACKGROUND_SETTINGS", { settings: { imageOpacity: 50 } });
  const half = await pixelAt(target.page);
  assert.ok(Math.abs(half[0] - 238) <= 2 && Math.abs(half[1] - 148) <= 2 && Math.abs(half[2] - 158) <= 2, JSON.stringify(half));
  await expectBackdrop(other.page, .65);
  assert.equal((await api("GET_STATE", { tabId: target.tabId })).opacity, 0);
  assert.equal((await api("GET_STATE", { tabId: other.tabId })).defaultOpacity, 100);
  await api("SET_BACKGROUND_SETTINGS", { settings: { imageOpacity: 0 } });
  assert.deepEqual(await pixelAt(target.page), [255, 255, 255, 255]);
  await api("SET_BACKGROUND_SETTINGS", { settings: { imageOpacity: 100 } });
  assert.deepEqual(await pixelAt(target.page), [220, 40, 60, 255]);
  assert.equal(await target.page.evaluate((id) => window.savedBackdrop === document.querySelector(`cpo-backdrop-${id}`), extensionId), true);
  assert.deepEqual((await api("GET_BACKGROUND")).backgroundImage, image);
});

test("popup image fade updates preview, persists on reopen, and flushes final value when closed rapidly", async () => {
  const target = await newPage();
  await api("SET_BACKGROUND", { backgroundImage: await makeBackground("#487da3") });
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 40 });
  await openCurrentPopup(target);
  await controlPage.locator("#image-opacity").evaluate((input) => {
    input.value = "45"; input.dispatchEvent(new Event("input", { bubbles: true })); input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await waitUntil(() => api("GET_BACKGROUND"), (state) => state.backgroundSettings.imageOpacity === 45, "saved image fade");
  assert.equal(await controlPage.locator("#background-image").evaluate((image) => getComputedStyle(image).opacity), "0.45");
  await expectBackdrop(target.page, .4);
  await openCurrentPopup(target);
  assert.equal(await controlPage.locator("#image-opacity").inputValue(), "45");
  assert.equal(await controlPage.locator("#image-opacity-value").textContent(), "45%");
  const viewport = controlPage.viewportSize();
  await controlPage.setViewportSize({ width: 366, height: 600 });
  await controlPage.locator(".footnote").scrollIntoViewIfNeeded();
  await controlPage.screenshot({ path: path.join(artifacts, "popup-image-fade.png") });
  await controlPage.setViewportSize(viewport);
  await target.page.screenshot({ path: path.join(artifacts, "page-image-faded.png") });
  const popup = await context.newPage();
  await target.page.bringToFront();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup.waitForFunction(() => !document.getElementById("image-opacity").disabled);
  await popup.locator("#image-opacity").evaluate((input) => {
    for (const value of [90, 35, 0]) { input.value = String(value); input.dispatchEvent(new Event("input", { bubbles: true })); }
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await popup.close();
  await waitUntil(() => api("GET_BACKGROUND"), (state) => state.backgroundSettings.imageOpacity === 0, "final image fade after popup closes");
  assert.equal((await api("GET_STATE", { tabId: target.tabId })).opacity, 40);
});

test("custom base requires no image, uses chosen color, works on existing and new tabs, and restores at 100", async () => {
  const target = await newPage();
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 0 });
  await openCurrentPopup(target);
  await controlPage.locator("#tab-base").click();
  await controlPage.locator("#base-custom").check();
  await controlPage.locator("#background-color").evaluate((input) => {
    input.value = "#123456"; input.dispatchEvent(new Event("input", { bubbles: true })); input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await waitUntil(() => api("GET_BACKGROUND"), (state) => state.backgroundSettings.color === "#123456", "base color saved");
  await expectBackdrop(target.page, 0);
  assert.deepEqual(await pixelAt(target.page), [18, 52, 86, 255]);
  assert.equal((await api("GET_BACKGROUND")).backgroundImage, null);
  assert.equal(await controlPage.locator("#image-settings").isVisible(), false);
  assert.equal(await controlPage.locator("#base-settings").isVisible(), true);
  assert.equal(await controlPage.locator("#color-value").textContent(), "#123456");
  await controlPage.locator("#background-color").focus();
  assert.equal(await controlPage.locator("#background-color").evaluate(node => getComputedStyle(node).width), "42px");
  const viewport = controlPage.viewportSize();
  await controlPage.setViewportSize({ width: 366, height: 600 });
  await controlPage.locator("#background-color").scrollIntoViewIfNeeded();
  const layout = await controlPage.evaluate(() => {
    const color = document.getElementById("background-color").getBoundingClientRect();
    const mode = document.getElementById("base-mode").getBoundingClientRect();
    return { width: document.documentElement.scrollWidth <= innerWidth, colorVisible: color.top >= 0 && color.bottom <= innerHeight,
      modeVisible: mode.top >= 0 && mode.bottom <= innerHeight };
  });
  assert.deepEqual(layout, { width: true, colorVisible: true, modeVisible: true });
  await controlPage.screenshot({ path: path.join(artifacts, "popup-base-color.png") });
  await controlPage.setViewportSize(viewport);
  await api("SET_DEFAULT", { opacity: 35 });
  const fresh = await newPage();
  await expectBackdrop(fresh.page, .35);
  assert.equal((await api("GET_STATE", { tabId: target.tabId })).opacity, 0);
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 45 });
  await target.page.screenshot({ path: path.join(artifacts, "page-base-color.png") });
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 100 });
  await expectOpacity(target.page, 1);
  assert.equal(await target.page.locator(`cpo-backdrop-${extensionId}`).count(), 0);
  assert.equal((await api("GET_BACKGROUND")).backgroundSettings.color, "#123456");
});

test("background tabs navigate without changing layered appearance or saved preferences", async () => {
  const target = await newPage();
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 0 });
  const image = await makeBackground();
  await api("SET_BACKGROUND", { backgroundImage: image });
  await api("SET_BACKGROUND_SETTINGS", { settings: { imageOpacity: 30, baseMode: "custom", color: "#00aa88" } });
  await openCurrentPopup(target);
  const before = await api("GET_BACKGROUND");
  const pixels = await pixelAt(target.page);
  assert.ok(Math.abs(pixels[0] - 66) <= 2 && Math.abs(pixels[1] - 131) <= 2 && Math.abs(pixels[2] - 113) <= 2, JSON.stringify(pixels));
  await controlPage.locator("#tab-base").click();
  assert.equal(await controlPage.locator("#base-settings").isVisible(), true);
  assert.equal(await controlPage.locator("#image-settings").isVisible(), false);
  assert.equal(await controlPage.locator("#background-color").inputValue(), "#00aa88");
  assert.deepEqual(await api("GET_BACKGROUND"), before);
  assert.deepEqual(await pixelAt(target.page), pixels);
  await controlPage.locator("#tab-base").press("ArrowLeft");
  assert.equal(await controlPage.locator("#tab-image").getAttribute("aria-selected"), "true");
  assert.equal(await controlPage.locator("#tab-image").evaluate(node => document.activeElement === node), true);
  await controlPage.locator("#tab-image").press("End");
  assert.equal(await controlPage.locator("#tab-base").getAttribute("aria-selected"), "true");
  await controlPage.locator("#tab-base").press("Home");
  assert.equal(await controlPage.locator("#image-opacity").inputValue(), "30");
  assert.deepEqual(await api("GET_BACKGROUND"), before);
  await target.page.reload(); await expectBackdrop(target.page, 0);
  assert.deepEqual(await pixelAt(target.page), pixels);
  await api("CLEAR_BACKGROUND");
  assert.deepEqual(await pixelAt(target.page), [0, 170, 136, 255]);
  assert.equal(await target.page.locator("cpo-backdrop-" + extensionId).count(), 1);
});

test("protected-page popup can configure custom base and image fade changes reject invalid values", async () => {
  const target = await newPage("chrome://version", { exactUrl: true });
  await openCurrentPopup(target);
  assert.equal(await controlPage.locator("#current-range").isDisabled(), true);
  await controlPage.locator("#tab-base").click();
  await controlPage.locator("#base-custom").check();
  await controlPage.locator("#background-color").evaluate((input) => {
    input.value = "#abcdef"; input.dispatchEvent(new Event("input", { bubbles: true })); input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const expected = { imageEnabled: true, baseMode: "custom", color: "#abcdef", imageOpacity: 100 };
  await waitUntil(() => api("GET_BACKGROUND"), (state) => state.backgroundSettings.color === expected.color, "protected-page color save");
  for (const settings of [{ imageOpacity: 101 }, { color: "url(https://bad.invalid)" }, { mode: "remote" }]) {
    const response = await controlPage.evaluate((settings) => chrome.runtime.sendMessage({ channel: "chrome-page-opacity/v1", type: "SET_BACKGROUND_SETTINGS", settings }), settings);
    assert.equal(response.ok, false);
    assert.equal(response.error.code, "INVALID_BACKGROUND_SETTINGS");
    assert.deepEqual((await api("GET_BACKGROUND")).backgroundSettings, expected);
  }
  await api("SET_DEFAULT", { opacity: 0 });
  const fresh = await newPage();
  await expectBackdrop(fresh.page, 0);
  assert.deepEqual(await pixelAt(fresh.page), [171, 205, 239, 255]);
  const areas = await controlPage.evaluate(async () => ({ local: await chrome.storage.local.get(null), session: await chrome.storage.session.get(null), sync: await chrome.storage.sync.get(null) }));
  assert.deepEqual(areas.local.backgroundSettings, expected);
  assert.equal("backgroundSettings" in areas.session, false);
  assert.deepEqual(areas.sync, {});
});

test("system base follows live system preference without any popup open", async () => {
  const target = await newPage();
  await target.page.emulateMedia({ colorScheme: "light" });
  await api("SET_BACKGROUND_SETTINGS", { settings: { baseMode: "system" } });
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 0 });
  assert.deepEqual(await pixelAt(target.page), [255, 255, 255, 255]);
  await target.page.emulateMedia({ colorScheme: "dark" });
  await waitUntil(() => pixelAt(target.page), (pixel) => pixel[0] === 23 && pixel[1] === 27 && pixel[2] === 36, "live dark system base");
  await target.page.emulateMedia({ colorScheme: "light" });
  await waitUntil(() => pixelAt(target.page), (pixel) => pixel[0] === 255 && pixel[1] === 255 && pixel[2] === 255, "live light system base");
  assert.equal((await api("GET_STATE", { tabId: target.tabId })).opacity, 0);
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 100 });
  await target.page.emulateMedia({ colorScheme: "dark" });
  assert.equal(await target.page.locator("cpo-backdrop-" + extensionId).count(), 0);
  assert.equal(await target.page.locator("html").evaluate(node => node.style.cssText), "");
});

test("custom base remains fixed through system changes and remembered color survives source toggles", async () => {
  const target = await newPage();
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 0 });
  await openCurrentPopup(target);
  await controlPage.locator("#tab-base").click();
  await controlPage.locator("#background-color").evaluate(input => {
    input.value = "#234567"; input.dispatchEvent(new Event("input")); input.dispatchEvent(new Event("change"));
  });
  await waitUntil(() => api("GET_BACKGROUND"), state => state.backgroundSettings.color === "#234567");
  await target.page.emulateMedia({ colorScheme: "dark" });
  assert.deepEqual(await pixelAt(target.page), [35, 69, 103, 255]);
  await controlPage.locator("#base-system").check();
  await waitUntil(() => api("GET_BACKGROUND"), state => state.backgroundSettings.baseMode === "system");
  assert.equal(await controlPage.locator("#background-color").isDisabled(), true);
  assert.deepEqual(await pixelAt(target.page), [23, 27, 36, 255]);
  await controlPage.emulateMedia({ colorScheme: "dark" });
  await waitUntil(() => controlPage.locator("#base-preview").evaluate(node => getComputedStyle(node).backgroundColor), color => color === "rgb(23, 27, 36)");
  await controlPage.locator("#base-custom").check();
  await waitUntil(() => api("GET_BACKGROUND"), state => state.backgroundSettings.baseMode === "custom");
  assert.equal(await controlPage.locator("#background-color").inputValue(), "#234567");
  assert.deepEqual(await pixelAt(target.page), [35, 69, 103, 255]);
});

test("image alpha and fade multiply over the independent custom base", async () => {
  const target = await newPage();
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 0 });
  const image = await makeBackground("rgba(220, 40, 60, 0.5)");
  await api("SET_BACKGROUND", { backgroundImage: image });
  await api("SET_BACKGROUND_SETTINGS", { settings: { baseMode: "custom", color: "#143c64", imageOpacity: 50 } });
  const pixel = await pixelAt(target.page);
  // Image effective alpha = 0.5 * 0.5, over RGB(20,60,100).
  assert.ok(Math.abs(pixel[0] - 70) <= 2 && Math.abs(pixel[1] - 55) <= 2 && Math.abs(pixel[2] - 90) <= 2, JSON.stringify(pixel));
  assert.equal((await api("GET_BACKGROUND")).backgroundImage.dataUrl, image.dataUrl);
  await api("SET_BACKGROUND_SETTINGS", { settings: { imageOpacity: 0 } });
  assert.deepEqual(await pixelAt(target.page), [20, 60, 100, 255]);
});

test("image checkbox hides only image, retains pixels/fade and leaves base behind on deletion", async () => {
  const target = await newPage();
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 0 });
  const image = await makeBackground();
  await api("SET_BACKGROUND", { backgroundImage: image });
  await api("SET_BACKGROUND_SETTINGS", { settings: { baseMode: "custom", color: "#102030", imageOpacity: 60 } });
  await openCurrentPopup(target);
  const blended = await pixelAt(target.page);
  await controlPage.locator("#image-enabled").uncheck();
  await waitUntil(() => api("GET_BACKGROUND"), state => !state.backgroundSettings.imageEnabled);
  assert.deepEqual(await pixelAt(target.page), [16, 32, 48, 255]);
  assert.equal(await controlPage.locator("#image-opacity").isDisabled(), true);
  await openCurrentPopup(target);
  assert.equal(await controlPage.locator("#image-enabled").isChecked(), false);
  await controlPage.locator("#image-enabled").check();
  await waitUntil(() => api("GET_BACKGROUND"), state => state.backgroundSettings.imageEnabled);
  assert.deepEqual(await pixelAt(target.page), blended);
  assert.equal((await api("GET_BACKGROUND")).backgroundImage.dataUrl, image.dataUrl);
  await controlPage.locator("#clear-background").click();
  await waitUntil(() => api("GET_BACKGROUND"), state => state.backgroundImage === null);
  assert.deepEqual(await pixelAt(target.page), [16, 32, 48, 255]);
  assert.equal((await api("GET_BACKGROUND")).backgroundSettings.imageOpacity, 60);
});

test("popup has exact three themes, follows live system and explicit themes override it", async () => {
  const target = await newPage();
  await openCurrentPopup(target);
  const select = controlPage.locator("#popup-theme");
  assert.deepEqual(await select.locator("option").allTextContents(), ["跟随系统", "皓月白", "日蚀黑"]);
  const scheme = () => controlPage.locator("html").evaluate(node => getComputedStyle(node).colorScheme);
  await controlPage.emulateMedia({ colorScheme: "light" });
  assert.equal(await scheme(), "light");
  await controlPage.emulateMedia({ colorScheme: "dark" });
  assert.equal(await scheme(), "dark");
  await select.selectOption("light");
  await waitUntil(() => api("GET_THEME"), state => state.popupTheme === "light");
  assert.equal(await scheme(), "light");
  await select.selectOption("dark");
  await waitUntil(() => api("GET_THEME"), state => state.popupTheme === "dark");
  await controlPage.emulateMedia({ colorScheme: "light" });
  assert.equal(await scheme(), "dark");
  await openCurrentPopup(target);
  assert.equal(await select.inputValue(), "dark");
  assert.equal(await scheme(), "dark");
  await select.selectOption("system");
  await waitUntil(() => api("GET_THEME"), state => state.popupTheme === "system");
  assert.equal(await scheme(), "light");
  await controlPage.emulateMedia({ colorScheme: "dark" });
  assert.equal(await scheme(), "dark");
});

test("popup themes do not change webpage base, image, tab opacity or default and stay local", async () => {
  const target = await newPage();
  await target.page.emulateMedia({ colorScheme: "dark" });
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 0 });
  await api("SET_DEFAULT", { opacity: 45 });
  const image = await makeBackground();
  await api("SET_BACKGROUND", { backgroundImage: image });
  await api("SET_BACKGROUND_SETTINGS", { settings: { baseMode: "system", imageOpacity: 20 } });
  await openCurrentPopup(target);
  const before = await api("GET_STATE", { tabId: target.tabId });
  const background = await api("GET_BACKGROUND");
  const pixel = await pixelAt(target.page);
  for (const theme of ["dark", "light", "system"]) {
    await controlPage.locator("#popup-theme").selectOption(theme);
    await waitUntil(() => api("GET_THEME"), state => state.popupTheme === theme);
    assert.deepEqual(await api("GET_STATE", { tabId: target.tabId }), before);
    assert.deepEqual(await api("GET_BACKGROUND"), background);
    assert.deepEqual(await pixelAt(target.page), pixel);
  }
  const areas = await controlPage.evaluate(async () => ({ local: await chrome.storage.local.get(null), session: await chrome.storage.session.get(null), sync: await chrome.storage.sync.get(null) }));
  assert.equal(areas.local.popupTheme, "system");
  assert.equal("popupTheme" in areas.session, false);
  assert.deepEqual(areas.sync, {});
});

test("theme save error restores last saved appearance and allows retry", async () => {
  const target = await newPage();
  await openCurrentPopup(target);
  await controlPage.evaluate(() => {
    const original = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = (message, ...args) => message.type === "SET_THEME"
      ? Promise.resolve({ ok: false, error: { message: "测试存储失败" } }) : original(message, ...args);
  });
  await controlPage.locator("#popup-theme").selectOption("dark");
  await controlPage.waitForFunction(() => document.getElementById("status").dataset.tone === "error");
  assert.equal(await controlPage.locator("#popup-theme").inputValue(), "system");
  assert.equal(await controlPage.locator("#popup-theme").isDisabled(), false);
  assert.equal((await api("GET_THEME")).popupTheme, "system");
  await openCurrentPopup(target);
  await controlPage.locator("#popup-theme").selectOption("dark");
  await waitUntil(() => api("GET_THEME"), state => state.popupTheme === "dark");
});

test("light and dark settings pages fit the popup and theme stays last in local backgrounds", async () => {
  const target = await newPage();
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 40 });
  await api("SET_BACKGROUND", { backgroundImage: await makeBackground("#6a8caf") });
  await openCurrentPopup(target);
  const viewport = controlPage.viewportSize();
  await controlPage.setViewportSize({ width: 366, height: 600 });
  for (const theme of ["light", "dark"]) {
    await controlPage.locator("#popup-theme").selectOption(theme);
    await waitUntil(() => api("GET_THEME"), state => state.popupTheme === theme);
    for (const tab of ["image", "base"]) {
      await controlPage.locator("#tab-" + tab).click();
      await controlPage.locator("#popup-theme").scrollIntoViewIfNeeded();
      const layout = await controlPage.evaluate(() => {
        const theme = document.getElementById("popup-theme").getBoundingClientRect();
        const card = document.querySelector(".background-card");
        return { overflow: document.documentElement.scrollWidth > innerWidth,
          visible: theme.top >= 0 && theme.bottom <= innerHeight,
          last: card.lastElementChild.classList.contains("theme-settings"),
          scheme: getComputedStyle(document.documentElement).colorScheme };
      });
      assert.deepEqual(layout, { overflow: false, visible: true, last: true, scheme: theme });
      await controlPage.screenshot({ path: path.join(artifacts, "popup-" + theme + "-" + tab + ".png") });
    }
    await controlPage.evaluate(() => { document.body.scrollTop = 0; window.scrollTo(0, 0); });
    await controlPage.screenshot({ path: path.join(artifacts, "popup-" + theme + "-top.png") });
  }
  await controlPage.setViewportSize(viewport);
});

test("top configuration button imports its source URL and effective settings and saves a reusable profile", async () => {
  const target = await newPage("/reader?kind=book#chapter");
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 42 });
  const image = await makeBackground();
  await api("SET_BACKGROUND", { backgroundImage: image });
  await api("SET_BACKGROUND_SETTINGS", { settings: { baseMode: "custom", color: "#123456", imageOpacity: 45 } });
  const manager = await openProfileManager(target);
  assert.equal(await manager.locator("#import-tab").inputValue(), String(target.tabId));
  await manager.locator("#import-current-profile").click();
  await manager.waitForFunction(() => !document.getElementById("profile-fields").disabled && !document.getElementById("profile-dirty").hidden);
  assert.equal(await manager.locator("#profile-url").inputValue(), target.url.split("#")[0]);
  assert.equal(await manager.locator("#profile-opacity").inputValue(), "42");
  assert.equal(await manager.locator("#profile-color").inputValue(), "#123456");
  assert.equal(await manager.locator("#profile-image-opacity").inputValue(), "45");
  assert.equal(await manager.locator("#profile-image").getAttribute("src"), image.dataUrl);
  assert.equal((await api("GET_PROFILES")).profiles.length, 0);
  await manager.locator("#profile-name").fill("阅读配置");
  await manager.locator("#profile-opacity").fill("27");
  await expectOpacity(target.page, .42); // Draft edits do not apply.
  await manager.locator("#save-profile").click();
  const saved = (await waitProfileCount(1)).profiles[0];
  await expectOpacity(target.page, .27);
  assert.equal(saved.name, "阅读配置");
  assert.equal(saved.url, target.url.split("#")[0]);
  await target.page.close();
  const reopened = await newPage(target.url, { exactUrl: true });
  await expectOpacity(reopened.page, .27);
  const actual = await api("GET_PROFILE", { id: saved.id });
  assert.equal(actual.profile.backgroundImage.dataUrl, image.dataUrl);
  assert.equal(actual.profile.backgroundSettings.imageOpacity, 45);
  await openCurrentPopup(reopened);
  assert.equal(await controlPage.locator("#profile-notice").isVisible(), true);
  assert.ok((await controlPage.locator("#profile-notice").textContent()).includes("阅读配置"));
});

test("opening configuration flushes the popup slider's final pending value before current-source import", async () => {
  const target = await newPage(); await openCurrentPopup(target);
  await controlPage.locator("#current-range").evaluate(input => {
    for (const value of [10, 20, 33]) { input.value = String(value); input.dispatchEvent(new Event("input", { bubbles: true })); }
  });
  const created = context.waitForEvent("page");
  await controlPage.locator("#open-configuration").click();
  const manager = await created; await manager.waitForLoadState();
  await manager.waitForFunction(() => !document.getElementById("profile-fields").disabled);
  await manager.locator("#import-current-profile").click();
  await manager.waitForFunction(() => document.getElementById("profile-opacity").value === "33");
  assert.equal(await manager.locator("#import-tab").inputValue(), String(target.tabId));
  await expectOpacity(target.page, .33);
});

test("page profiles outrank sites, distinguish query strings and restore site/default after deletion", async () => {
  await api("SET_DEFAULT", { opacity: 72 });
  const url = server.origin + "/specific?q=1";
  const site = await saveUrlProfile(url, { scope: "site", opacity: 20 });
  const page = await saveUrlProfile(url, { opacity: 40 });
  assert.equal(site.url, server.origin);
  const exact = await newPage(url + "#part", { exactUrl: true });
  const other = await newPage(server.origin + "/specific?q=2", { exactUrl: true });
  await expectOpacity(exact.page, .4); await expectOpacity(other.page, .2);
  await api("DELETE_PROFILE", { id: page.id }); await expectOpacity(exact.page, .2);
  await api("DELETE_PROFILE", { id: site.id });
  await expectOpacity(exact.page, .72); await expectOpacity(other.page, .72);
  assert.equal((await api("GET_STATE", { tabId: exact.tabId })).matchedProfile, null);
});

test("temporary matched-tab opacity stays independent, survives reload and resets after leaving or reopening", async () => {
  await api("SET_DEFAULT", { opacity: 62 });
  const url = server.origin + "/remember?q=1";
  await saveUrlProfile(url, { opacity: 35 });
  const a = await newPage(url, { exactUrl: true }), b = await newPage(url, { exactUrl: true });
  await api("SET_OPACITY", { tabId: a.tabId, opacity: 47 });
  await expectOpacity(a.page, .47); await expectOpacity(b.page, .35);
  await a.page.reload(); await expectOpacity(a.page, .47);
  await a.page.goto(server.origin + "/unmatched"); await expectOpacity(a.page, .62);
  await a.page.goto(url); await expectOpacity(a.page, .35);
  await api("SET_OPACITY", { tabId: a.tabId, opacity: 48 });
  await a.page.goto("chrome://version");
  await api("GET_STATE", { tabId: a.tabId });
  await a.page.goto(url); await expectOpacity(a.page, .35);
  await api("SET_DEFAULT", { opacity: 90 });
  const fresh = await newPage(url, { exactUrl: true }); await expectOpacity(fresh.page, .35);
  await a.page.close();
  await waitUntil(() => controlPage.evaluate(() => chrome.storage.session.get(null)), values => !("profileTab:" + a.tabId in values));
});

test("SPA query navigation reconciles profiles, while hash navigation keeps the temporary tab value", async () => {
  await api("SET_DEFAULT", { opacity: 67 });
  const url = server.origin + "/spa?q=1";
  await saveUrlProfile(url, { opacity: 25 });
  const target = await newPage(url, { exactUrl: true }); await expectOpacity(target.page, .25);
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 40 });
  await target.page.evaluate(() => { location.hash = "section"; }); await expectOpacity(target.page, .4);
  await target.page.evaluate(() => { history.pushState({}, "", "/spa?q=2"); }); await expectOpacity(target.page, .67);
  await target.page.evaluate(() => { history.back(); }); await expectOpacity(target.page, .25);
  await target.page.evaluate(() => { history.replaceState({}, "", "/spa?q=2"); }); await expectOpacity(target.page, .67);
});

test("saved background snapshots remain independent when globals and source image are changed", async () => {
  const image = await makeBackground();
  const url = server.origin + "/private-background";
  const profile = await saveUrlProfile(url, { opacity: 0, backgroundImage: image,
    backgroundSettings: { imageEnabled: true, baseMode: "custom", color: "#143c64", imageOpacity: 50 } });
  const target = await newPage(url, { exactUrl: true });
  const original = await pixelAt(target.page);
  assert.deepEqual(original, [120, 50, 80, 255]);
  await api("SET_BACKGROUND", { backgroundImage: await makeBackground("#00ff00") });
  await api("SET_BACKGROUND_SETTINGS", { settings: { color: "#ffffff", imageOpacity: 100 } });
  await api("CLEAR_BACKGROUND");
  assert.deepEqual(await pixelAt(target.page), original);
  await target.page.reload(); await expectOpacity(target.page, 0);
  assert.deepEqual(await pixelAt(target.page), original);
  assert.equal((await api("GET_PROFILE", { id: profile.id })).profile.backgroundImage.dataUrl, image.dataUrl);
  const unmatched = await newPage(); await expectOpacity(unmatched.page, 1);
  await openCurrentPopup(target);
  assert.equal(await controlPage.locator("#background-title").textContent(), "本地背景 · 全局");
  const manager = await openProfileManager(target);
  await manager.locator("#import-current-profile").click();
  await manager.waitForFunction(() => document.getElementById("profile-image").getAttribute("src") !== null);
  assert.equal(await manager.locator("#profile-image").getAttribute("src"), image.dataUrl);
});

test("configuration editor validates URLs, renders names as text, handles updates and confirmed deletion", async () => {
  const target = await newPage();
  const manager = await openProfileManager(target);
  await manager.locator("#profile-url").fill("javascript:alert(1)");
  await manager.locator("#save-profile").click();
  await manager.waitForFunction(() => document.getElementById("profile-status").dataset.tone === "error");
  assert.equal((await api("GET_PROFILES")).profiles.length, 0);
  const name = '<img src=x onerror="alert(1)">';
  await manager.locator("#profile-name").fill(name);
  await manager.locator("#profile-url").fill(target.url);
  await manager.locator("#profile-opacity").fill("32");
  await manager.locator("#save-profile").click();
  await waitProfileCount(1); await expectOpacity(target.page, .32);
  assert.equal(await manager.locator("#profiles-list strong").textContent(), name);
  assert.equal(await manager.locator("#profiles-list img").count(), 0);
  await manager.locator("#profile-opacity").fill("46");
  await expectOpacity(target.page, .32);
  await manager.locator("#save-profile").click(); await expectOpacity(target.page, .46);
  assert.equal((await api("GET_PROFILES")).profiles.length, 1);
  manager.once("dialog", dialog => dialog.accept());
  await manager.locator("#delete-profile").click();
  await waitProfileCount(0); await expectOpacity(target.page, 1);
});

test("source import uses the captured tab's latest URL, not the active configuration page, and detects closure", async () => {
  const target = await newPage();
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 43 });
  const manager = await openProfileManager(target);
  const latest = server.origin + "/latest-source?q=2#part";
  await target.page.goto(latest); await expectOpacity(target.page, .43);
  await manager.locator("#import-current-profile").click();
  await manager.waitForFunction(() => document.getElementById("profile-url").value.includes("latest-source"));
  assert.equal(await manager.locator("#profile-url").inputValue(), latest.split("#")[0]);
  assert.equal(await manager.locator("#profile-opacity").inputValue(), "43");
  await target.page.close();
  manager.once("dialog", dialog => dialog.accept());
  await manager.locator("#import-current-profile").click();
  await manager.waitForFunction(() => document.getElementById("profile-status").dataset.tone === "error");
  assert.equal((await api("GET_PROFILES")).profiles.length, 0);
  await manager.locator("#refresh-import-tabs").click();
  await manager.waitForFunction(() => document.getElementById("import-current-profile").disabled);
});

test("protected pages can open configuration management but cannot be imported as a saved webpage", async () => {
  const target = await newPage("chrome://version", { exactUrl: true });
  const manager = await openProfileManager(target);
  assert.equal(await manager.locator("#import-current-profile").isDisabled(), true);
  assert.equal(await manager.locator("#profile-url").inputValue(), "");
  assert.equal(await manager.locator("#save-profile").isDisabled(), false);
  const response = await controlPage.evaluate(tabId => chrome.runtime.sendMessage({ channel: "chrome-page-opacity/v1", type: "IMPORT_PROFILE_SOURCE", tabId }), target.tabId);
  assert.equal(response.ok, false); assert.equal(response.error.code, "UNSUPPORTED_PAGE");
});

test("configuration image edits are local drafts until save and never replace the global image", async () => {
  const target = await newPage(); const globalImage = await makeBackground("#00aa88");
  await api("SET_BACKGROUND", { backgroundImage: globalImage });
  const manager = await openProfileManager(target);
  await manager.locator("#import-current-profile").click();
  await manager.waitForFunction(() => !document.getElementById("profile-fields").disabled && !document.getElementById("profile-dirty").hidden);
  const image = await makeBackground("#487da3");
  await manager.locator("#profile-file").setInputFiles({ name: "profile-only.png", mimeType: "image/png", buffer: Buffer.from(image.dataUrl.split(",")[1], "base64") });
  await manager.waitForFunction(() => !document.getElementById("profile-fields").disabled && document.getElementById("profile-image-info").textContent.includes("profile-only.png"));
  assert.equal((await api("GET_BACKGROUND")).backgroundImage.id, globalImage.id);
  await manager.locator("#profile-opacity").fill("0");
  await manager.locator("#save-profile").click(); await waitProfileCount(1); await expectOpacity(target.page, 0);
  const pixel = await pixelAt(target.page);
  assert.ok(Math.abs(pixel[0] - 72) <= 3 && Math.abs(pixel[1] - 125) <= 3 && Math.abs(pixel[2] - 163) <= 3, JSON.stringify(pixel));
  await manager.locator("#profile-clear-image").click();
  assert.deepEqual(await pixelAt(target.page), pixel);
  await manager.locator("#save-profile").click();
  await waitUntil(() => pixelAt(target.page), value => value[0] === 255 && value[1] === 255 && value[2] === 255);
  assert.equal((await api("GET_BACKGROUND")).backgroundImage.id, globalImage.id);
});

test("configuration save failure keeps the draft and existing webpage, then permits retry", async () => {
  const target = await newPage(); const manager = await openProfileManager(target);
  await manager.locator("#profile-url").fill(target.url); await manager.locator("#profile-opacity").fill("23");
  await manager.evaluate(() => {
    const original = chrome.runtime.sendMessage.bind(chrome.runtime);
    window.restoreMessages = () => { chrome.runtime.sendMessage = original; };
    chrome.runtime.sendMessage = (message, ...args) => message.type === "SAVE_PROFILE"
      ? Promise.resolve({ ok: false, error: { message: "测试保存失败" } }) : original(message, ...args);
  });
  await manager.locator("#save-profile").click();
  await manager.waitForFunction(() => document.getElementById("profile-status").dataset.tone === "error");
  assert.equal(await manager.locator("#profile-opacity").inputValue(), "23");
  assert.equal(await manager.locator("#save-profile").isDisabled(), false);
  assert.equal((await api("GET_PROFILES")).profiles.length, 0); await expectOpacity(target.page, 1);
  await manager.evaluate(() => window.restoreMessages());
  await manager.locator("#save-profile").click(); await waitProfileCount(1); await expectOpacity(target.page, .23);
});

test("page content cannot save profiles and stale navigation payloads cannot apply another URL's settings", async () => {
  const target = await newPage(); await api("SET_OPACITY", { tabId: target.tabId, opacity: 50 });
  const response = await controlPage.evaluate(async tabId => {
    const [result] = await chrome.scripting.executeScript({ target: { tabId }, func: async () => {
      return chrome.runtime.sendMessage({ channel: "chrome-page-opacity/v1", type: "SAVE_PROFILE", profile: {} });
    } }); return result.result;
  }, target.tabId);
  assert.equal(response.ok, false); assert.equal(response.error.code, "INVALID_SENDER");
  const rejected = await controlPage.evaluate(({ tabId, settings }) => chrome.tabs.sendMessage(tabId, {
    channel: "chrome-page-opacity/v1", type: "PAGE_APPLY", pageUrl: "https://wrong.example/", opacity: 0, styleInstalled: true,
    backgroundSettings: settings, backgroundImage: null,
  }), { tabId: target.tabId, settings: (await api("GET_BACKGROUND")).backgroundSettings });
  assert.equal(rejected.ok, false); await expectOpacity(target.page, .5);
  assert.equal((await api("GET_PROFILES")).profiles.length, 0);
});

test("configuration manager follows popup theme, stays responsive and makes no network requests when saving", async () => {
  const target = await newPage(); await api("SET_THEME", { theme: "dark" });
  const manager = await openProfileManager(target);
  assert.equal(await manager.locator("html").evaluate(node => getComputedStyle(node).colorScheme), "dark");
  await manager.locator("#import-current-profile").click();
  await manager.waitForFunction(() => !document.getElementById("profile-fields").disabled && !document.getElementById("profile-dirty").hidden);
  const requests = [], listen = request => requests.push(request.url()); context.on("request", listen);
  await manager.locator("#save-profile").click(); await waitProfileCount(1);
  context.off("request", listen); assert.deepEqual(requests, []);
  await manager.setViewportSize({ width: 1080, height: 900 });
  await manager.evaluate(() => window.scrollTo(0, 0));
  await manager.screenshot({ path: path.join(artifacts, "profiles-dark-desktop.png"), fullPage: true, animations: "disabled" });
  await api("SET_THEME", { theme: "light" });
  await manager.waitForFunction(() => getComputedStyle(document.documentElement).colorScheme === "light");
  await manager.waitForFunction(() => ["rgb(237, 243, 250)", "rgb(226, 236, 248)"].includes(getComputedStyle(document.getElementById("new-profile")).backgroundColor));
  await manager.screenshot({ path: path.join(artifacts, "profiles-light-desktop.png"), fullPage: true, animations: "disabled" });
  await manager.setViewportSize({ width: 366, height: 700 });
  assert.equal(await manager.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await manager.locator("#save-profile").scrollIntoViewIfNeeded();
  await manager.screenshot({ path: path.join(artifacts, "profiles-light-mobile.png"), animations: "disabled" });
  const values = await controlPage.evaluate(async () => ({ local: await chrome.storage.local.get(null), session: await chrome.storage.session.get(null), sync: await chrome.storage.sync.get(null) }));
  assert.equal(values.local.urlProfiles.profiles.length, 1);
  assert.equal("urlProfiles" in values.session, false); assert.deepEqual(values.sync, {});
});

test("legacy image-only and exclusive modes upgrade in the real worker without losing image or defaults", async () => {
  const image = await makeBackground();
  for (const legacy of [null, { mode: "color", imageOpacity: 34, color: "#123456" }, { mode: "image", imageOpacity: 52, color: "#234567" }]) {
    await controlPage.evaluate(async ({ image, legacy }) => {
      await chrome.storage.local.set({ backgroundImage: image, defaultOpacity: 45, popupTheme: "dark" });
      if (legacy) await chrome.storage.local.set({ backgroundSettings: legacy });
      else await chrome.storage.local.remove("backgroundSettings");
    }, { image, legacy });
    await reloadExtension();
    const state = await api("GET_BACKGROUND");
    assert.deepEqual(state.backgroundImage, image);
    assert.deepEqual(state.backgroundSettings, { imageEnabled: legacy?.mode !== "color", imageOpacity: legacy?.imageOpacity ?? 100,
      baseMode: "custom", color: legacy?.color ?? "#ffffff" });
    assert.equal((await api("GET_STATE")).defaultOpacity, 45);
    assert.equal((await api("GET_THEME")).popupTheme, "dark");
    assert.equal(await controlPage.locator("#popup-theme").inputValue(), "dark");
    const target = await newPage();
    await api("SET_OPACITY", { tabId: target.tabId, opacity: 0 });
    const expectedPixel = legacy?.mode === "color" ? [18, 52, 86, 255] :
      legacy === null ? [220, 40, 60, 255] : [131, 54, 81, 255];
    const actualPixel = await pixelAt(target.page);
    assert.ok(actualPixel.every((value, index) => Math.abs(value - expectedPixel[index]) <= 1), JSON.stringify(actualPixel));
    await target.page.close();
  }
});

test("worker termination does not lose independent tab snapshots", async () => {
  const target = await newPage();
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 38 });
  await api("SET_DEFAULT", { opacity: 72 });
  const image = await makeBackground();
  await api("SET_BACKGROUND", { backgroundImage: image });
  await api("SET_BACKGROUND_SETTINGS", { settings: { imageOpacity: 44 } });
  const workerProfile = await saveUrlProfile(server.origin + "/worker-profile", { opacity: 26 });
  const matched = await newPage(workerProfile.url, { exactUrl: true });
  await api("SET_OPACITY", { tabId: matched.tabId, opacity: 49 });
  const devtools = await context.newCDPSession(controlPage);
  const versions = new Map();
  devtools.on("ServiceWorker.workerVersionUpdated", ({ versions: updates }) => {
    for (const version of updates) versions.set(version.versionId, version);
  });
  await devtools.send("ServiceWorker.enable");
  const version = await waitUntil(
    async () => [...versions.values()].find((entry) => entry.scriptURL.includes(extensionId)),
    (entry) => entry?.runningStatus === "running", "running extension worker",
  );
  await devtools.send("ServiceWorker.stopWorker", { versionId: version.versionId });
  await waitUntil(async () => versions.get(version.versionId), (entry) => entry.runningStatus === "stopped", "stopped extension worker");
  assert.equal((await api("GET_STATE", { tabId: target.tabId })).opacity, 38);
  await waitUntil(async () => versions.get(version.versionId), (entry) => entry.runningStatus === "running", "restarted extension worker");
  await expectBackdrop(target.page, .38);
  assert.equal((await api("GET_BACKGROUND")).backgroundSettings.imageOpacity, 44);
  assert.equal((await api("GET_BACKGROUND")).backgroundImage.id, image.id);
  assert.equal((await api("GET_STATE", { tabId: target.tabId })).defaultOpacity, 72);
  await expectOpacity(matched.page, .49);
  assert.equal((await api("GET_STATE", { tabId: matched.tabId })).opacity, 49);
  assert.equal((await api("GET_STATE", { tabId: matched.tabId })).matchedProfile.id, workerProfile.id);
  await devtools.detach();
});

test("extension reload clears per-tab overrides and reconnects existing pages", async () => {
  await api("SET_DEFAULT", { opacity: 77 });
  const target = await newPage();
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 14 });
  await expectOpacity(target.page, .14);
  const other = await newPage();
  await api("SET_OPACITY", { tabId: other.tabId, opacity: 22 });
  const image = await makeBackground();
  await api("SET_BACKGROUND", { backgroundImage: image });
  await api("SET_BACKGROUND_SETTINGS", { settings: { imageOpacity: 42, color: "#aabbcc" } });
  const reloadProfile = await saveUrlProfile(server.origin + "/reload-profile", { opacity: 26 });
  const matched = await newPage(reloadProfile.url, { exactUrl: true });
  await api("SET_OPACITY", { tabId: matched.tabId, opacity: 17 });
  await api("SET_THEME", { theme: "dark" });
  await reloadExtension();
  await expectBackdrop(other.page, .77);
  const state = await api("GET_STATE", { tabId: target.tabId });
  assert.equal(state.defaultOpacity, 77);
  assert.equal(state.opacity, 77);
  await expectBackdrop(target.page, .77);
  assert.deepEqual((await api("GET_BACKGROUND")).backgroundSettings, { imageEnabled: true, baseMode: "custom", imageOpacity: 42, color: "#aabbcc" });
  assert.equal((await api("GET_BACKGROUND")).backgroundImage.id, image.id);
  assert.equal((await api("GET_THEME")).popupTheme, "dark");
  await expectOpacity(matched.page, .26);
  assert.equal((await api("GET_STATE", { tabId: matched.tabId })).matchedProfile.id, reloadProfile.id);
});

test("browser restart keeps the default but resets per-tab overrides", async () => {
  await api("SET_DEFAULT", { opacity: 64 });
  const target = await newPage();
  await api("SET_OPACITY", { tabId: target.tabId, opacity: 7 });
  const image = await makeBackground();
  await api("SET_BACKGROUND", { backgroundImage: image });
  await api("SET_BACKGROUND_SETTINGS", { settings: { imageEnabled: false, baseMode: "custom", color: "#abcdef", imageOpacity: 35 } });
  const persistentUrl = server.origin + "/persistent-url-profile";
  const persistentProfile = await saveUrlProfile(persistentUrl, { opacity: 21 });
  await api("SET_THEME", { theme: "light" });
  await context.close();
  await launch();
  const fresh = await newPage();
  await expectBackdrop(fresh.page, .64);
  assert.equal((await api("GET_BACKGROUND")).backgroundImage.id, image.id);
  const state = await api("GET_STATE", { tabId: fresh.tabId });
  assert.equal(state.defaultOpacity, 64);
  const snapshots = await controlPage.evaluate(() => chrome.storage.session.get(null));
  assert.ok(Object.values(snapshots).every((value) => value === 64));
  assert.deepEqual((await api("GET_BACKGROUND")).backgroundSettings, { imageEnabled: false, baseMode: "custom", color: "#abcdef", imageOpacity: 35 });
  await api("SET_OPACITY", { tabId: fresh.tabId, opacity: 0 });
  assert.deepEqual(await pixelAt(fresh.page), [171, 205, 239, 255]);
  assert.equal((await api("GET_THEME")).popupTheme, "light");
  assert.equal(await controlPage.locator("#popup-theme").inputValue(), "light");
  const remembered = await newPage(persistentUrl, { exactUrl: true });
  await expectOpacity(remembered.page, .21);
  assert.equal((await api("GET_STATE", { tabId: remembered.tabId })).matchedProfile.url, persistentUrl);
  assert.equal((await api("GET_PROFILE", { id: persistentProfile.id })).profile.backgroundImage.dataUrl, image.dataUrl);
  assert.deepEqual(pageErrors, []);
});