import { AppError, CHANNEL, errorResponse } from "./lib/protocol.js";
import { createStateStore, createSerialQueue } from "./lib/state-store.js";
import { createPageController } from "./lib/page-controller.js";
import { createChromePages } from "./lib/page-adapter.js";

const queue = createSerialQueue();
const store = createStateStore(chrome.storage);
const controller = createPageController({ tabs: chrome.tabs, pages: createChromePages(chrome), store });
let initialized = false;

function run(operation) {
  return queue.run(async () => {
    if (!initialized) {
      // Restrict direct storage access to extension pages and the worker.
      // Content scripts receive only the processed pixels needed for display.
      await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
      await controller.initialize();
      initialized = true;
    }
    return operation();
  });
}

function background(operation) {
  run(operation).catch((error) => {
    // Never log URLs, titles or raw Chrome errors, which may contain page URLs.
    console.warn("Page Opacity:", error instanceof AppError ? error.code : "BACKGROUND_FAILED");
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.channel !== CHANNEL) return false;
  run(async () => {
    if (sender.id !== chrome.runtime.id) throw new AppError("INVALID_SENDER", "无效的请求来源。");
    if (message.type === "PAGE_READY") {
      if (!sender.tab || sender.frameId !== 0) throw new AppError("INVALID_SENDER", "仅支持顶层网页。");
      await controller.pageReady(sender.tab.id);
      return { ok: true };
    }
    if (!sender.url?.startsWith(chrome.runtime.getURL(""))) {
      throw new AppError("INVALID_SENDER", "此操作仅允许从扩展面板发起。");
    }
    return { ok: true, state: await controller.dispatch(message) };
  }).then(sendResponse, (error) => sendResponse(errorResponse(error)));
  return true;
});

chrome.tabs.onCreated.addListener((tab) => background(() => controller.created(tab)));
chrome.tabs.onRemoved.addListener((tabId) => background(() => controller.removed(tabId)));
chrome.tabs.onReplaced.addListener((added, removed) => background(() => controller.replaced(added, removed)));
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url || changeInfo.status === "complete") {
    background(async () => {
      try { await controller.pageReady(tabId); } catch { /* unsupported or closing page */ }
    });
  }
});
chrome.runtime.onInstalled.addListener(() => background(() => controller.initializeExistingPages()));
chrome.runtime.onStartup.addListener(() => background(() => controller.initializeExistingPages()));

// Register every event listener synchronously before doing initialization work.
background(() => {});