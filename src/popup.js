import { DEFAULT_BASE_URL, DEFAULT_MODEL, GATEWAY_PRESETS } from "./typesafe.js";

const DEFAULTS = {
  provider: "llmgateway",
  baseUrl: DEFAULT_BASE_URL,
  model: DEFAULT_MODEL,
  apiKey: "",
  enabled: true,
  threshold: 0.7,
  mode: "remove",
  toast: true,
  animate: true,
};
const $ = (id) => document.getElementById(id);

function detectProvider(baseUrl) {
  const clean = (baseUrl || "").trim().replace(/\/+$/, "");
  for (const [key, preset] of Object.entries(GATEWAY_PRESETS)) {
    if (key !== "custom" && preset.baseUrl === clean) return key;
  }
  return "custom";
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function loadStats() {
  const { totalBlocked = 0, xFeedbackExamples = [] } = await chrome.storage.local.get({
    totalBlocked: 0,
    xFeedbackExamples: [],
  });
  $("statTotal").textContent = totalBlocked;
  const adCnt = xFeedbackExamples.filter((f) => f.verdict === "ad").length;
  const okCnt = xFeedbackExamples.filter((f) => f.verdict === "not_ad").length;
  $("feedbackStat").textContent = `Jev 피드백 학습: 광고 ${adCnt}건 · 정상 ${okCnt}건`;
  const tab = await activeTab();
  if (!tab?.id) return;
  try {
    const s = await chrome.tabs.sendMessage(tab.id, { type: "getStats" });
    $("statPage").textContent = s?.removedOnPage ?? 0;
    $("pageError").textContent = s?.lastError ? `Error: ${s.lastError}` : "";
    $("pageError").className = s?.lastError ? "hint error" : "hint";
  } catch {
    $("pageError").textContent = "Active only on x.com / twitter.com.";
    $("pageError").className = "hint";
  }
}

async function init() {
  const s = await chrome.storage.sync.get(DEFAULTS);
  $("enabled").checked = s.enabled;
  $("provider").value = s.provider in GATEWAY_PRESETS ? s.provider : detectProvider(s.baseUrl);
  $("baseUrl").value = s.baseUrl;
  $("model").value = s.model;
  $("apiKey").value = s.apiKey;
  $("threshold").value = s.threshold;
  $("thresholdValue").textContent = Number(s.threshold).toFixed(2);
  $("mode").value = s.mode;
  $("toast").checked = s.toast;
  if (!s.apiKey) {
    $("keyStatus").textContent = "Enter your key – nothing happens without one.";
    $("keyStatus").className = "hint error";
  }
  await loadStats();
}

$("enabled").addEventListener("change", (e) => chrome.storage.sync.set({ enabled: e.target.checked }));
$("mode").addEventListener("change", (e) => chrome.storage.sync.set({ mode: e.target.value }));
$("toast").addEventListener("change", (e) => chrome.storage.sync.set({ toast: e.target.checked }));
$("threshold").addEventListener("input", (e) => {
  $("thresholdValue").textContent = Number(e.target.value).toFixed(2);
});
$("threshold").addEventListener("change", (e) => chrome.storage.sync.set({ threshold: Number(e.target.value) }));

$("provider").addEventListener("change", (e) => {
  const provider = e.target.value;
  const preset = GATEWAY_PRESETS[provider];
  if (provider !== "custom" && preset) {
    $("baseUrl").value = preset.baseUrl;
    $("model").value = preset.model;
    chrome.storage.sync.set({ provider, baseUrl: preset.baseUrl, model: preset.model });
  } else {
    chrome.storage.sync.set({ provider });
    $("baseUrl").focus();
  }
});

let urlTimer = null;
$("baseUrl").addEventListener("input", (e) => {
  clearTimeout(urlTimer);
  const baseUrl = e.target.value.trim();
  const provider = detectProvider(baseUrl);
  $("provider").value = provider;
  urlTimer = setTimeout(() => {
    chrome.storage.sync.set({ provider, baseUrl });
  }, 300);
});

let modelTimer = null;
$("model").addEventListener("input", (e) => {
  clearTimeout(modelTimer);
  const model = e.target.value.trim() || DEFAULT_MODEL;
  modelTimer = setTimeout(() => {
    chrome.storage.sync.set({ model });
  }, 300);
});

let keyTimer = null;
$("apiKey").addEventListener("input", (e) => {
  clearTimeout(keyTimer);
  const apiKey = e.target.value.trim();
  keyTimer = setTimeout(() => {
    chrome.storage.sync.set({ apiKey });
    $("keyStatus").textContent = apiKey ? "Saved." : "Enter your key – nothing happens without one.";
    $("keyStatus").className = apiKey ? "hint ok" : "hint error";
  }, 300);
});

$("testKey").addEventListener("click", async () => {
  clearTimeout(urlTimer);
  clearTimeout(modelTimer);
  clearTimeout(keyTimer);
  const baseUrl = $("baseUrl").value.trim() || DEFAULT_BASE_URL;
  const model = $("model").value.trim() || DEFAULT_MODEL;
  const apiKey = $("apiKey").value.trim();
  const provider = $("provider").value;
  await chrome.storage.sync.set({ provider, baseUrl, model, apiKey });

  $("keyStatus").textContent = "Checking…";
  $("keyStatus").className = "hint";
  const res = await chrome.runtime.sendMessage({ type: "testKey" });
  if (res?.error) {
    $("keyStatus").textContent = `Error: ${res.error}`;
    $("keyStatus").className = "hint error";
  } else {
    $("keyStatus").textContent = `OK – ${res.model} (${res.latencyMs} ms)`;
    $("keyStatus").className = "hint ok";
  }
});

$("rescan").addEventListener("click", async () => {
  const tab = await activeTab();
  if (!tab?.id) return;
  try {
    await chrome.tabs.sendMessage(tab.id, { type: "rescan" });
    setTimeout(loadStats, 1500);
  } catch {
    $("pageError").textContent = "Not active on this page.";
  }
});

$("resetFeedback").addEventListener("click", async () => {
  await chrome.storage.local.set({
    xFeedbackExamples: [],
    xFlaggedAccounts: {},
    xIgnoredAccounts: {},
  });
  await loadStats();
  const tab = await activeTab();
  if (tab?.id) chrome.tabs.sendMessage(tab.id, { type: "rescan" }).catch(() => {});
});

init();
