import { CHANNEL } from "./lib/protocol.js";
import { resolveBaseColor } from "./lib/appearance.js";
import { importBackgroundImage } from "./lib/image-import.js";
import { normalizeProfileUrl, validateProfileDraft } from "./lib/url-profiles.js";

const byId = id => document.getElementById(id);
const systemScheme = matchMedia("(prefers-color-scheme: dark)");
const sourceParameter = new URL(location.href).searchParams.get("tabId");
const sourceTabId = sourceParameter !== null && /^\d+$/.test(sourceParameter) && Number.isSafeInteger(Number(sourceParameter)) ? Number(sourceParameter) : null;
let profiles = [], draft = null, dirty = false, busy = true, sources = [];

async function request(type, extra = {}) {
  const result = await chrome.runtime.sendMessage({ channel: CHANNEL, type, ...extra });
  if (!result?.ok) throw new Error(result?.error?.message ?? "连接后台失败，请重新打开配置页。");
  return result.state;
}
function status(message, tone = "") {
  byId("profile-status").textContent = message;
  byId("profile-status").dataset.tone = tone;
}
function setBusy(value) {
  busy = value;
  byId("profile-fields").disabled = value;
  for (const id of ["save-profile", "new-profile", "refresh-import-tabs", "import-tab"]) byId(id).disabled = value;
  byId("import-current-profile").disabled = value || !byId("import-tab").value;
  byId("delete-profile").disabled = value || !draft?.id;
  for (const button of byId("profiles-list").querySelectorAll("button")) button.disabled = value;
  preview();
}
function setDirty(value) {
  dirty = value;
  byId("profile-dirty").hidden = !value;
}
function mayReplaceDraft() { return !dirty || confirm("当前编辑尚未保存，确定放弃这些修改吗？"); }
function range(id, value) {
  byId(id).value = String(value);
  byId(id).style.setProperty("--progress", value + "%");
  byId(id + "-value").value = value + "%";
}
function readDraft() {
  return { ...(draft.id ? { id: draft.id } : {}), name: byId("profile-name").value,
    url: byId("profile-url").value, scope: byId("profile-scope").value, opacity: Number(byId("profile-opacity").value),
    backgroundSettings: { imageEnabled: byId("profile-image-enabled").checked, imageOpacity: Number(byId("profile-image-opacity").value),
      baseMode: byId("profile-base-mode").value, color: byId("profile-color").value }, backgroundImage: draft.backgroundImage };
}
function preview() {
  if (!draft) return;
  const settings = { baseMode: byId("profile-base-mode").value, color: byId("profile-color").value };
  byId("profile-preview").style.backgroundColor = resolveBaseColor(settings, systemScheme.matches);
  byId("profile-color").disabled = busy || settings.baseMode !== "custom";
  byId("profile-color-value").value = settings.color.toUpperCase();
  const image = draft.backgroundImage;
  const visible = Boolean(image) && byId("profile-image-enabled").checked;
  byId("profile-image").hidden = !visible;
  if (image && byId("profile-image").getAttribute("src") !== image.dataUrl) byId("profile-image").src = image.dataUrl;
  if (!image) byId("profile-image").removeAttribute("src");
  byId("profile-image").style.opacity = String(Number(byId("profile-image-opacity").value) / 100);
  byId("profile-image-empty").hidden = visible;
  byId("profile-image-empty").textContent = image ? "图片已隐藏，使用底色" : "未设置图片，使用底色";
  byId("profile-image-info").textContent = image ? image.name + " · " + image.width + " × " + image.height + " · " + Math.max(1, Math.round(image.bytes / 1024)) + " KB" : "尚未设置背景图";
  byId("profile-clear-image").disabled = busy || !image;
  byId("profile-image-enabled").disabled = busy || !image;
  byId("profile-image-opacity").disabled = busy || !visible;
  byId("profile-scope-help").textContent = byId("profile-scope").value === "page"
    ? "保留查询参数，忽略 # 片段；同域名的其他网页不会被修改。"
    : "按协议、域名和端口匹配整个网站；不包含其他子域名。保存时会移除路径和参数。";
}
function renderList() {
  const list = byId("profiles-list"); list.replaceChildren();
  byId("profile-count").textContent = profiles.length + " / 100";
  byId("profiles-empty").hidden = profiles.length > 0;
  for (const profile of profiles) {
    const item = document.createElement("li"), button = document.createElement("button");
    button.type = "button"; button.className = "profile-entry"; button.dataset.id = profile.id;
    button.setAttribute("aria-current", String(draft?.id === profile.id));
    const title = document.createElement("strong"), detail = document.createElement("small");
    title.textContent = profile.name || profile.url;
    detail.textContent = (profile.scope === "page" ? "网页" : "网站") + " · " + profile.opacity + "% · " + profile.url;
    button.append(title, detail); item.append(button); list.append(item);
    button.disabled = busy;
    button.addEventListener("click", () => run(async () => {
      if (!mayReplaceDraft()) return;
      const state = await request("GET_PROFILE", { id: profile.id });
      renderDraft(state.profile); status("已载入配置，修改后点击保存。尚未保存的编辑不会影响网页。");
    }));
  }
}
function renderDraft(value) {
  draft = value;
  byId("profile-name").value = value.name;
  byId("profile-url").value = value.url;
  byId("profile-scope").value = value.scope;
  byId("profile-base-mode").value = value.backgroundSettings.baseMode;
  byId("profile-color").value = value.backgroundSettings.color;
  byId("profile-image-enabled").checked = value.backgroundSettings.imageEnabled;
  range("profile-opacity", value.opacity);
  range("profile-image-opacity", value.backgroundSettings.imageOpacity);
  byId("profile-editor-title").textContent = value.id ? "编辑网址配置" : "新建网址配置";
  setDirty(false); renderList(); preview();
}
async function run(operation) {
  if (busy) return;
  setBusy(true);
  try { await operation(); } catch (error) { status(error.message || "操作失败，请重试。", "error"); }
  finally { setBusy(false); }
}
async function refreshSources(preferred = byId("import-tab").value) {
  sources = (await request("GET_IMPORT_TABS")).tabs;
  const select = byId("import-tab"); select.replaceChildren();
  const placeholder = document.createElement("option"); placeholder.value = ""; placeholder.textContent = "请选择已打开的普通网页"; select.append(placeholder);
  for (const tab of sources) {
    const option = document.createElement("option"); option.value = String(tab.id); option.textContent = tab.url; select.append(option);
  }
  if (sources.some(tab => String(tab.id) === String(preferred))) select.value = String(preferred);
}
byId("import-tab").addEventListener("change", () => { byId("import-current-profile").disabled = busy || !byId("import-tab").value; });
byId("refresh-import-tabs").addEventListener("click", () => run(async () => {
  await refreshSources(); status("来源列表已更新；只导入你主动选择的网页。");
}));
byId("import-current-profile").addEventListener("click", () => run(async () => {
  if (!mayReplaceDraft()) return;
  const state = await request("IMPORT_PROFILE_SOURCE", { tabId: Number(byId("import-tab").value) });
  renderDraft(state.profile); setDirty(true);
  status("已导入网页地址和当前实际配置；请点击保存配置，之后打开该网址会自动应用。", "success");
}));
byId("new-profile").addEventListener("click", () => run(async () => {
  if (!mayReplaceDraft()) return;
  renderDraft((await request("GET_PROFILE_DEFAULTS")).profile);
  status("已新建配置，初始值来自当前全局默认设置。填写网址后保存。");
}));
byId("profile-fields").addEventListener("input", () => {
  if (busy) return;
  setDirty(true); range("profile-opacity", Number(byId("profile-opacity").value));
  range("profile-image-opacity", Number(byId("profile-image-opacity").value)); preview();
});
byId("profile-fields").addEventListener("change", () => { if (!busy) { setDirty(true); preview(); } });
systemScheme.addEventListener("change", preview);
byId("profile-upload").addEventListener("click", () => byId("profile-file").click());
byId("profile-file").addEventListener("change", () => {
  const file = byId("profile-file").files?.[0]; byId("profile-file").value = "";
  if (!file) return;
  run(async () => {
    status("正在本机处理图片，请先不要关闭配置页…");
    draft.backgroundImage = await importBackgroundImage(file);
    byId("profile-image-enabled").checked = true; setDirty(true); preview();
    status("图片已在本机处理；点击保存配置后仅用于此网址。", "success");
  });
});
byId("profile-clear-image").addEventListener("click", () => {
  if (busy) return;
  draft.backgroundImage = null; setDirty(true); preview();
  status("已从编辑草稿中清除图片；保存后生效，不修改全局图片。");
});
byId("profile-form").addEventListener("submit", event => {
  event.preventDefault(); run(async () => {
    const value = readDraft(); validateProfileDraft(value);
    const duplicate = profiles.find(profile => profile.scope === value.scope && profile.url === normalizeProfileUrl(value.url, value.scope) && profile.id !== value.id);
    if (duplicate && !value.id && !confirm("该网址已有配置，确定用当前设置覆盖它吗？")) return;
    status("正在保存网址配置…");
    const state = await request("SAVE_PROFILE", { profile: value });
    profiles = state.profiles; renderDraft(state.profile);
    status("网址配置已保存在本机，匹配的已打开网页已更新，下次打开自动应用。" + (state.skippedTabs ? " 部分页面需刷新或授权后生效。" : ""), "success");
  });
});
byId("delete-profile").addEventListener("click", () => run(async () => {
  if (!draft?.id || !confirm("确定删除此网址配置吗？匹配网页会恢复其他适用配置或原标签页设置。")) return;
  const state = await request("DELETE_PROFILE", { id: draft.id });
  profiles = state.profiles; renderDraft((await request("GET_PROFILE_DEFAULTS")).profile);
  status("配置已删除；全局设置和其他网址配置未改变。" + (state.skippedTabs ? " 部分页面需刷新后生效。" : ""), "success");
}));

async function initialize() {
  try {
    const [list, defaults, theme] = await Promise.all([request("GET_PROFILES"), request("GET_PROFILE_DEFAULTS"), request("GET_THEME")]);
    profiles = list.profiles; document.documentElement.dataset.theme = theme.popupTheme;
    renderDraft(defaults.profile); await refreshSources(sourceTabId);
    status("配置已就绪。可一键导入来源网页，或手动添加网址；未保存的编辑不会应用。");
    setBusy(false);
  } catch (error) { status(error.message || "读取配置失败，请刷新后重试。", "error"); }
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.popupTheme) document.documentElement.dataset.theme = ["system", "light", "dark"].includes(changes.popupTheme.newValue) ? changes.popupTheme.newValue : "system";
});
window.addEventListener("beforeunload", event => { if (dirty) { event.preventDefault(); event.returnValue = ""; } });
initialize();
