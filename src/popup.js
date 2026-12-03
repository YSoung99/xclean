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
  showPreview: true,
  localFastFilter: true,
  blockAffiliateDomains: true,
  animate: true,
};

const PROVIDER_SHORT_LABELS = {
  llmgateway: "LLM Gateway",
  vercel: "Vercel AI",
  pydantic: "Pydantic AI",
  typesafe: "TypeSafe",
  custom: "Custom",
};

const HANDLE_RE = /^[a-z0-9_]{1,20}$/;
const $ = (id) => document.getElementById(id);

let localState = {
  totalBlocked: 0,
  totalLocalSaved: 0,
  xIgnoredAccounts: {},
  xFlaggedAccounts: {},
  xCustomKeywords: [],
  xFeedbackExamples: [],
};
let currentProfileHandle = "";

function detectProvider(baseUrl) {
  const clean = (baseUrl || "").trim().replace(/\/+$/, "");
  for (const [key, preset] of Object.entries(GATEWAY_PRESETS)) {
    if (key !== "custom" && preset.baseUrl === clean) return key;
  }
  return "custom";
}

function normalizeHandle(raw) {
  const clean = (raw || "").trim().replace(/^@+/, "").toLowerCase();
  return HANDLE_RE.test(clean) ? clean : "";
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
    statusDot.title = "API 키 필요 (로컬 필터만 활성)";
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

function setManageStatus(message, kind = "") {
  const el = $("manageStatus");
  el.textContent = message || "";
  el.className = kind ? `hint ${kind}` : "hint";
}

function makeChip(text, toneClass, onRemove) {
  const chip = document.createElement("span");
  chip.className = `chip ${toneClass}`;
  const label = document.createElement("span");
  label.textContent = text;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "chip-remove";
  btn.textContent = "×";
  btn.title = `${text} 삭제`;
  btn.setAttribute("aria-label", `${text} 삭제`);
  btn.addEventListener("click", onRemove);
  chip.append(label, btn);
  return chip;
}

function renderEmpty(container, text) {
  const empty = document.createElement("span");
  empty.className = "empty-note";
  empty.textContent = text;
  container.appendChild(empty);
}

function renderWhitelist() {
  const listEl = $("whitelistList");
  listEl.replaceChildren();
  const handles = Object.keys(localState.xIgnoredAccounts || {}).sort();
  $("wlCount").textContent = handles.length;

  const quickBtn = $("quickWhitelistBtn");
  if (currentProfileHandle && !localState.xIgnoredAccounts[currentProfileHandle]) {
    quickBtn.hidden = false;
    quickBtn.textContent = `+ @${currentProfileHandle} 허용`;
  } else {
    quickBtn.hidden = true;
  }

  if (!handles.length) {
    renderEmpty(listEl, "등록된 허용 계정이 없습니다.");
    return;
  }
  for (const h of handles) {
    listEl.appendChild(
      makeChip(`@${h}`, "chip--green", async () => {
        delete localState.xIgnoredAccounts[h];
        await chrome.storage.local.set({ xIgnoredAccounts: localState.xIgnoredAccounts });
        renderAllLists();
      }),
    );
  }
}

function renderBlocklist() {
  const listEl = $("blocklistList");
  listEl.replaceChildren();
  const handles = Object.keys(localState.xFlaggedAccounts || {}).sort();
  $("blCount").textContent = handles.length;

  if (!handles.length) {
    renderEmpty(listEl, "등록된 차단 계정이 없습니다.");
    return;
  }
  for (const h of handles) {
    listEl.appendChild(
      makeChip(`@${h}`, "chip--red", async () => {
        delete localState.xFlaggedAccounts[h];
        await chrome.storage.local.set({ xFlaggedAccounts: localState.xFlaggedAccounts });
        renderAllLists();
      }),
    );
  }
}

function renderKeywords() {
  const listEl = $("keywordList");
  listEl.replaceChildren();
  const keywords = Array.isArray(localState.xCustomKeywords) ? localState.xCustomKeywords : [];
  $("kwCount").textContent = keywords.length;

  if (!keywords.length) {
    renderEmpty(listEl, "등록된 키워드/도메인이 없습니다.");
    return;
  }
  keywords.forEach((kw, idx) => {
    listEl.appendChild(
      makeChip(kw, "chip--blue", async () => {
        localState.xCustomKeywords = localState.xCustomKeywords.filter((_, i) => i !== idx);
        await chrome.storage.local.set({ xCustomKeywords: localState.xCustomKeywords });
        renderAllLists();
      }),
    );
  });
}

function renderFeedbackList() {
  const listEl = $("feedbackList");
  listEl.replaceChildren();
  const items = Array.isArray(localState.xFeedbackExamples) ? localState.xFeedbackExamples : [];

  if (!items.length) {
    renderEmpty(listEl, "아직 학습된 피드백이 없습니다. 타임라인에서 광고/아님 버튼으로 학습시킬 수 있습니다.");
    return;
  }
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    const row = document.createElement("div");
    row.className = "fb-row";

    const main = document.createElement("div");
    main.className = "fb-row-main";

    const tag = document.createElement("span");
    const isAd = item.verdict === "ad";
    tag.className = `fb-tag ${isAd ? "fb-tag--ad" : "fb-tag--ok"}`;
    tag.textContent = isAd ? "광고" : "정상";

    const preview = document.createElement("span");
    preview.className = "fb-text";
    if (item.author_handle) {
      const strong = document.createElement("strong");
      strong.textContent = item.author_handle;
      preview.appendChild(strong);
    }
    const snippet = (item.text || item.card_text || (item.external_links || []).join(" ") || "(내용 없음)").slice(0, 80);
    preview.appendChild(document.createTextNode(snippet));

    main.append(tag, preview);

    const del = document.createElement("button");
    del.type = "button";
    del.className = "fb-del";
    del.textContent = "×";
    del.title = "이 피드백 삭제";
    del.setAttribute("aria-label", "피드백 삭제");
    del.addEventListener("click", async () => {
      localState.xFeedbackExamples = localState.xFeedbackExamples.filter((_, idx) => idx !== i);
      await chrome.storage.local.set({ xFeedbackExamples: localState.xFeedbackExamples });
      renderAllLists();
    });

    row.append(main, del);
    listEl.appendChild(row);
  }
}

function renderSummaryCounts() {
  const wlCnt = Object.keys(localState.xIgnoredAccounts || {}).length;
  const blCnt = Object.keys(localState.xFlaggedAccounts || {}).length;
  const kwCnt = (localState.xCustomKeywords || []).length;
  const fbItems = localState.xFeedbackExamples || [];
  const adCnt = fbItems.filter((f) => f.verdict === "ad").length;
  const okCnt = fbItems.filter((f) => f.verdict === "not_ad").length;

  $("statTotal").textContent = localState.totalBlocked || 0;
  $("statLocalSaved").textContent = localState.totalLocalSaved || 0;
  $("statWhitelistCnt").textContent = wlCnt;
  $("statBlockedAccounts").textContent = blCnt;
  $("statFeedbackCnt").textContent = fbItems.length;

  $("manageSummary").textContent = `허용 ${wlCnt} · 차단 ${blCnt} · 키워드 ${kwCnt}`;
  $("feedbackSummary").textContent = `광고 ${adCnt} · 정상 ${okCnt}`;
}

function renderAllLists() {
  renderSummaryCounts();
  renderWhitelist();
  renderBlocklist();
  renderKeywords();
  renderFeedbackList();
}

async function addWhitelistHandle(raw) {
  const handle = normalizeHandle(raw);
  if (!handle) {
    setManageStatus("올바른 X 핸들(@username)을 입력해 주세요.", "error");
    return false;
  }
  localState.xIgnoredAccounts[handle] = true;
  delete localState.xFlaggedAccounts[handle];
  await chrome.storage.local.set({
    xIgnoredAccounts: localState.xIgnoredAccounts,
    xFlaggedAccounts: localState.xFlaggedAccounts,
  });
  renderAllLists();
  setManageStatus(`@${handle} 화이트리스트에 추가됨`, "ok");
  return true;
}

async function addBlocklistHandle(raw) {
  const handle = normalizeHandle(raw);
  if (!handle) {
    setManageStatus("올바른 X 핸들(@username)을 입력해 주세요.", "error");
    return false;
  }
  localState.xFlaggedAccounts[handle] = { p: 1.0, forceHide: true, reason: "수동 차단" };
  delete localState.xIgnoredAccounts[handle];
  await chrome.storage.local.set({
    xFlaggedAccounts: localState.xFlaggedAccounts,
    xIgnoredAccounts: localState.xIgnoredAccounts,
  });
  renderAllLists();
  setManageStatus(`@${handle} 차단 계정에 추가됨`, "ok");
  return true;
}

async function addCustomKeyword(raw) {
  const kw = (raw || "").trim();
  if (!kw || kw.length > 60) {
    setManageStatus("1~60자 사이의 키워드 또는 도메인을 입력해 주세요.", "error");
    return false;
  }
  const lower = kw.toLowerCase();
  if (localState.xCustomKeywords.some((k) => k.toLowerCase() === lower)) {
    setManageStatus("이미 등록된 키워드입니다.", "error");
    return false;
  }
  localState.xCustomKeywords.push(kw);
  await chrome.storage.local.set({ xCustomKeywords: localState.xCustomKeywords });
  renderAllLists();
  setManageStatus(`키워드 "${kw}" 추가됨`, "ok");
  return true;
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function loadStats() {
  const data = await chrome.storage.local.get({
    totalBlocked: 0,
    totalLocalSaved: 0,
    xFeedbackExamples: [],
    xFlaggedAccounts: {},
    xIgnoredAccounts: {},
    xCustomKeywords: [],
  });

  localState = {
    totalBlocked: data.totalBlocked || 0,
    totalLocalSaved: data.totalLocalSaved || 0,
    xFeedbackExamples: Array.isArray(data.xFeedbackExamples) ? data.xFeedbackExamples : [],
    xFlaggedAccounts: data.xFlaggedAccounts || {},
    xIgnoredAccounts: data.xIgnoredAccounts || {},
    xCustomKeywords: Array.isArray(data.xCustomKeywords) ? data.xCustomKeywords : [],
  };

  const tab = await activeTab();
  if (!tab?.id) {
    currentProfileHandle = "";
    renderAllLists();
    showPageBanner(null, "");
    return;
  }

  try {
    const s = await chrome.tabs.sendMessage(tab.id, { type: "getStats" });
    $("statPage").textContent = s?.removedOnPage ?? 0;
    currentProfileHandle = s?.profileHandle || "";
    renderAllLists();
    if (s?.lastError) {
      showPageBanner("error", `오류: ${s.lastError}`);
    } else {
      showPageBanner(null, "");
    }
  } catch {
    currentProfileHandle = "";
    renderAllLists();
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
  $("localFastFilter").checked = s.localFastFilter !== false;
  $("blockAffiliateDomains").checked = s.blockAffiliateDomains !== false;
  $("toast").checked = s.toast !== false;
  $("showPreview").checked = s.showPreview !== false;
  updateGatewaySummary();
  updateStatusIndicators({ enabled: s.enabled, apiKey: s.apiKey });

  if (!s.apiKey) {
    $("gatewayDetails").open = true;
    $("keyStatus").textContent = "API 키를 입력해 주세요. 키 없이는 AI 판별이 동작하지 않습니다.";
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

$("localFastFilter").addEventListener("change", (e) => {
  chrome.storage.sync.set({ localFastFilter: e.target.checked });
});

$("blockAffiliateDomains").addEventListener("change", (e) => {
  chrome.storage.sync.set({ blockAffiliateDomains: e.target.checked });
});

$("toast").addEventListener("change", (e) => chrome.storage.sync.set({ toast: e.target.checked }));
$("showPreview").addEventListener("change", (e) => chrome.storage.sync.set({ showPreview: e.target.checked }));

$("threshold").addEventListener("input", (e) => {
  updateThresholdVisual(e.target.value);
});
$("threshold").addEventListener("change", (e) => chrome.storage.sync.set({ threshold: Number(e.target.value) }));

$("addWhitelistBtn").addEventListener("click", async () => {
  if (await addWhitelistHandle($("whitelistInput").value)) {
    $("whitelistInput").value = "";
  }
});
$("whitelistInput").addEventListener("keydown", async (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    if (await addWhitelistHandle($("whitelistInput").value)) {
      $("whitelistInput").value = "";
    }
  }
});

$("quickWhitelistBtn").addEventListener("click", async () => {
  if (currentProfileHandle) {
    await addWhitelistHandle(currentProfileHandle);
  }
});

$("addBlocklistBtn").addEventListener("click", async () => {
  if (await addBlocklistHandle($("blocklistInput").value)) {
    $("blocklistInput").value = "";
  }
});
$("blocklistInput").addEventListener("keydown", async (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    if (await addBlocklistHandle($("blocklistInput").value)) {
      $("blocklistInput").value = "";
    }
  }
});

$("addKeywordBtn").addEventListener("click", async () => {
  if (await addCustomKeyword($("keywordInput").value)) {
    $("keywordInput").value = "";
  }
});
$("keywordInput").addEventListener("keydown", async (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    if (await addCustomKeyword($("keywordInput").value)) {
      $("keywordInput").value = "";
    }
  }
});

$("exportDataBtn").addEventListener("click", async () => {
  const syncData = await chrome.storage.sync.get({
    threshold: 0.7,
    mode: "remove",
    toast: true,
    showPreview: true,
    localFastFilter: true,
    blockAffiliateDomains: true,
  });
  const backup = {
    app: "XClean",
    version: 1,
    exportedAt: new Date().toISOString(),
    sync: syncData,
    local: {
      xIgnoredAccounts: localState.xIgnoredAccounts,
      xFlaggedAccounts: localState.xFlaggedAccounts,
      xCustomKeywords: localState.xCustomKeywords,
      xFeedbackExamples: localState.xFeedbackExamples,
    },
  };
  const json = JSON.stringify(backup, null, 2);
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `xclean-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  let copied = false;
  try {
    await navigator.clipboard.writeText(json);
    copied = true;
  } catch {
    // clipboard may be unavailable in some contexts
  }
  setManageStatus(
    copied ? "백업 JSON 다운로드 및 클립보드 복사 완료 (API 키 제외)" : "백업 JSON 다운로드 완료 (API 키 제외)",
    "ok",
  );
});

$("toggleImportBtn").addEventListener("click", () => {
  $("importBox").hidden = !$("importBox").hidden;
  if (!$("importBox").hidden) $("importText").focus();
});

$("cancelImportBtn").addEventListener("click", () => {
  $("importBox").hidden = true;
  $("importText").value = "";
});

$("applyImportBtn").addEventListener("click", async () => {
  const raw = $("importText").value.trim();
  if (!raw) {
    setManageStatus("가져올 JSON을 붙여넣어 주세요.", "error");
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    setManageStatus("JSON 형식이 올바르지 않습니다.", "error");
    return;
  }
  if (!parsed || typeof parsed !== "object") {
    setManageStatus("유효한 백업 객체가 아닙니다.", "error");
    return;
  }

  const srcLocal = parsed.local && typeof parsed.local === "object" ? parsed.local : parsed;

  if (srcLocal.xIgnoredAccounts && typeof srcLocal.xIgnoredAccounts === "object") {
    for (const [k, v] of Object.entries(srcLocal.xIgnoredAccounts)) {
      if (!v) continue;
      const h = normalizeHandle(k);
      if (h) localState.xIgnoredAccounts[h] = true;
    }
  }

  if (srcLocal.xFlaggedAccounts && typeof srcLocal.xFlaggedAccounts === "object") {
    for (const [k, v] of Object.entries(srcLocal.xFlaggedAccounts)) {
      const h = normalizeHandle(k);
      if (!h || localState.xIgnoredAccounts[h]) continue;
      localState.xFlaggedAccounts[h] = {
        p: typeof v?.p === "number" ? v.p : 1.0,
        forceHide: v?.forceHide !== false,
        reason: typeof v?.reason === "string" ? v.reason.slice(0, 32) : "가져온 차단",
      };
    }
  }

  if (Array.isArray(srcLocal.xCustomKeywords)) {
    const seen = new Set(localState.xCustomKeywords.map((k) => k.toLowerCase()));
    for (const item of srcLocal.xCustomKeywords) {
      if (typeof item !== "string") continue;
      const kw = item.trim();
      if (kw && kw.length <= 60 && !seen.has(kw.toLowerCase())) {
        seen.add(kw.toLowerCase());
        localState.xCustomKeywords.push(kw);
      }
    }
  }

  if (Array.isArray(srcLocal.xFeedbackExamples)) {
    const valid = srcLocal.xFeedbackExamples.filter(
      (f) => f && (f.verdict === "ad" || f.verdict === "not_ad"),
    );
    localState.xFeedbackExamples = [...localState.xFeedbackExamples, ...valid].slice(-12);
  }

  await chrome.storage.local.set({
    xIgnoredAccounts: localState.xIgnoredAccounts,
    xFlaggedAccounts: localState.xFlaggedAccounts,
    xCustomKeywords: localState.xCustomKeywords,
    xFeedbackExamples: localState.xFeedbackExamples,
  });

  if (parsed.sync && typeof parsed.sync === "object") {
    const syncPatch = {};
    if (typeof parsed.sync.threshold === "number" && parsed.sync.threshold >= 0.3 && parsed.sync.threshold <= 0.95) {
      syncPatch.threshold = parsed.sync.threshold;
      $("threshold").value = parsed.sync.threshold;
      updateThresholdVisual(parsed.sync.threshold);
    }
    if (parsed.sync.mode === "remove" || parsed.sync.mode === "highlight") {
      syncPatch.mode = parsed.sync.mode;
      setModeUi(parsed.sync.mode);
    }
    if (typeof parsed.sync.toast === "boolean") {
      syncPatch.toast = parsed.sync.toast;
      $("toast").checked = parsed.sync.toast;
    }
    if (typeof parsed.sync.showPreview === "boolean") {
      syncPatch.showPreview = parsed.sync.showPreview;
      $("showPreview").checked = parsed.sync.showPreview;
    }
    if (typeof parsed.sync.localFastFilter === "boolean") {
      syncPatch.localFastFilter = parsed.sync.localFastFilter;
      $("localFastFilter").checked = parsed.sync.localFastFilter;
    }
    if (typeof parsed.sync.blockAffiliateDomains === "boolean") {
      syncPatch.blockAffiliateDomains = parsed.sync.blockAffiliateDomains;
      $("blockAffiliateDomains").checked = parsed.sync.blockAffiliateDomains;
    }
    if (Object.keys(syncPatch).length) {
      await chrome.storage.sync.set(syncPatch);
    }
  }

  renderAllLists();
  $("importBox").hidden = true;
  $("importText").value = "";
  setManageStatus("백업 데이터를 병합 적용했습니다.", "ok");
});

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
    $("keyStatus").textContent = apiKey ? "저장됨." : "API 키를 입력해 주세요. 키 없이는 AI 판별이 동작하지 않습니다.";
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
  localState.xFeedbackExamples = [];
  await chrome.storage.local.set({ xFeedbackExamples: [] });
  renderAllLists();
  const tab = await activeTab();
  if (tab?.id) chrome.tabs.sendMessage(tab.id, { type: "rescan" }).catch(() => {});
});

init();
