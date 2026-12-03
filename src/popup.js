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

const PROVIDER_SHORT_LABELS = {
  llmgateway: "LLM Gateway",
  vercel: "Vercel AI",
  pydantic: "Pydantic AI",
  typesafe: "TypeSafe",
  custom: "Custom",
};

const $ = (id) => document.getElementById(id);

function detectProvider(baseUrl) {
  const clean = (baseUrl || "").trim().replace(/\/+$/, "");
  for (const [key, preset] of Object.entries(GATEWAY_PRESETS)) {
    if (key !== "custom" && preset.baseUrl === clean) return key;
  }
  return "custom";
}

function updateThresholdVisual(value) {
  const slider = $("threshold");
  const min = Number(slider.min) || 0.3;
  const max = Number(slider.max) || 0.95;
  const num = Number(value);
  const pct = Math.max(0, Math.min(100, ((num - min) / (max - min)) * 100));
  slider.style.setProperty("--pct", `${pct.toFixed(1)}%`);
  $("thresholdValue").textContent = num.toFixed(2);
}

function setModeUi(mode) {
  const activeMode = mode === "highlight" ? "highlight" : "remove";
  document.querySelectorAll(".seg-btn[data-mode]").forEach((btn) => {
    const active = btn.dataset.mode === activeMode;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
}

function updateGatewaySummary() {
  const provider = $("provider").value;
  const model = $("model").value.trim() || DEFAULT_MODEL;
  const label = PROVIDER_SHORT_LABELS[provider] || "Custom";
  $("gatewaySummary").textContent = `${label} · ${model}`;
}

function updateStatusIndicators({ enabled, apiKey }) {
  const hasKey = Boolean((apiKey ?? $("apiKey").value).trim());
  const isEnabled = enabled ?? $("enabled").checked;

  const statusDot = $("statusDot");
  statusDot.className = "status-dot";
  if (isEnabled && hasKey) {
    statusDot.classList.add("is-ready");
    statusDot.title = "XClean 활성";
  } else if (isEnabled) {
    statusDot.classList.add("is-warn");
    statusDot.title = "API 키 필요";
  } else {
    statusDot.title = "일시 중지됨";
  }

  const gwDot = $("gatewayDot");
  gwDot.className = hasKey ? "dot dot--green" : "dot dot--amber";
}

function showPageBanner(kind, message) {
  const el = $("pageError");
  if (!message) {
    el.textContent = "";
    el.className = "banner";
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.textContent = message;
  el.className = kind === "error" ? "banner banner--error" : "banner banner--info";
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function loadStats() {
  const {
    totalBlocked = 0,
    xFeedbackExamples = [],
    xFlaggedAccounts = {},
  } = await chrome.storage.local.get({
    totalBlocked: 0,
    xFeedbackExamples: [],
    xFlaggedAccounts: {},
  });

  $("statTotal").textContent = totalBlocked;
  const adCnt = xFeedbackExamples.filter((f) => f.verdict === "ad").length;
  const okCnt = xFeedbackExamples.filter((f) => f.verdict === "not_ad").length;
  const blockedAccountCnt = Object.keys(xFlaggedAccounts || {}).length;

  $("statAdFb").textContent = adCnt;
  $("statOkFb").textContent = okCnt;
  $("statBlockedAccounts").textContent = blockedAccountCnt;

  const tab = await activeTab();
  if (!tab?.id) {
    showPageBanner(null, "");
    return;
  }
  try {
    const s = await chrome.tabs.sendMessage(tab.id, { type: "getStats" });
    $("statPage").textContent = s?.removedOnPage ?? 0;
    if (s?.lastError) {
      showPageBanner("error", `오류: ${s.lastError}`);
    } else {
      showPageBanner(null, "");
    }
  } catch {
    showPageBanner("info", "x.com 탭에서 활성화됩니다");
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
  updateThresholdVisual(s.threshold);
  setModeUi(s.mode);
  $("toast").checked = s.toast;
  updateGatewaySummary();
  updateStatusIndicators({ enabled: s.enabled, apiKey: s.apiKey });

  if (!s.apiKey) {
    $("gatewayDetails").open = true;
    $("keyStatus").textContent = "API 키를 입력해 주세요. 키 없이는 동작하지 않습니다.";
    $("keyStatus").className = "hint error";
  } else {
    $("gatewayDetails").open = false;
  }

  await loadStats();
  requestAnimationFrame(() => document.body.classList.add("is-ready"));
}

$("enabled").addEventListener("change", (e) => {
  chrome.storage.sync.set({ enabled: e.target.checked });
  updateStatusIndicators({ enabled: e.target.checked });
});

document.querySelectorAll(".seg-btn[data-mode]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const mode = btn.dataset.mode;
    setModeUi(mode);
    chrome.storage.sync.set({ mode });
  });
});

$("toast").addEventListener("change", (e) => chrome.storage.sync.set({ toast: e.target.checked }));

$("threshold").addEventListener("input", (e) => {
  updateThresholdVisual(e.target.value);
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
  updateGatewaySummary();
});

let urlTimer = null;
$("baseUrl").addEventListener("input", (e) => {
  clearTimeout(urlTimer);
  const baseUrl = e.target.value.trim();
  const provider = detectProvider(baseUrl);
  $("provider").value = provider;
  updateGatewaySummary();
  urlTimer = setTimeout(() => {
    chrome.storage.sync.set({ provider, baseUrl });
  }, 300);
});

let modelTimer = null;
$("model").addEventListener("input", (e) => {
  clearTimeout(modelTimer);
  const model = e.target.value.trim() || DEFAULT_MODEL;
  updateGatewaySummary();
  modelTimer = setTimeout(() => {
    chrome.storage.sync.set({ model });
  }, 300);
});

let keyTimer = null;
$("apiKey").addEventListener("input", (e) => {
  clearTimeout(keyTimer);
  const apiKey = e.target.value.trim();
  updateStatusIndicators({ apiKey });
  keyTimer = setTimeout(() => {
    chrome.storage.sync.set({ apiKey });
    $("keyStatus").textContent = apiKey ? "저장됨." : "API 키를 입력해 주세요. 키 없이는 동작하지 않습니다.";
    $("keyStatus").className = apiKey ? "hint ok" : "hint error";
  }, 300);
});

$("toggleKeyVisibility").addEventListener("click", () => {
  const input = $("apiKey");
  const showing = input.type === "text";
  input.type = showing ? "password" : "text";
  const btn = $("toggleKeyVisibility");
  btn.setAttribute("aria-pressed", String(!showing));
  btn.querySelector(".eye-open").hidden = !showing;
  btn.querySelector(".eye-closed").hidden = showing;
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
  updateGatewaySummary();
  updateStatusIndicators({ apiKey });

  $("keyStatus").textContent = "연결 확인 중…";
  $("keyStatus").className = "hint";
  const res = await chrome.runtime.sendMessage({ type: "testKey" });
  if (res?.error) {
    $("keyStatus").textContent = `오류: ${res.error}`;
    $("keyStatus").className = "hint error";
    $("gatewayDot").className = "dot dot--red";
  } else {
    $("keyStatus").textContent = `연결됨 · ${res.model} (${res.latencyMs} ms)`;
    $("keyStatus").className = "hint ok";
    $("gatewayDot").className = "dot dot--green";
  }
});

$("rescan").addEventListener("click", async () => {
  const tab = await activeTab();
  if (!tab?.id) return;
  try {
    await chrome.tabs.sendMessage(tab.id, { type: "rescan" });
    setTimeout(loadStats, 1500);
  } catch {
    showPageBanner("info", "x.com 탭에서 활성화됩니다");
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
