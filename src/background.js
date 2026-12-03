// MV3 service worker: holds the gateway config & API key, calls Jev, keeps the badge.
import { DEFAULT_BASE_URL, DEFAULT_MODEL, judgeCandidates, testConnection } from "./typesafe.js";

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

// Let the content script read/write its session-scoped verdict cache (xcleanSessionVerdicts).
chrome.storage.session?.setAccessLevel?.({ accessLevel: "TRUSTED_AND_UNTRUSTED_CONTEXTS" }).catch(() => {});

async function getSettings() {
  return chrome.storage.sync.get(DEFAULTS);
}

const badgeCounts = new Map(); // tabId -> ads removed on the current page

async function setBadge(tabId, count) {
  const text = count > 0 ? String(count) : "";
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: "#1d9bf0" });
    await chrome.action.setBadgeTextColor?.({ tabId, color: "#ffffff" });
    await chrome.action.setBadgeText({ tabId, text });
  } catch {
    // tab may be gone
  }
}

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === "loading") {
    badgeCounts.delete(tabId);
    setBadge(tabId, 0);
  }
});
chrome.tabs.onRemoved.addListener((tabId) => badgeCounts.delete(tabId));

async function addToTotal(n, localSaved = 0) {
  const { totalBlocked = 0, totalLocalSaved = 0 } = await chrome.storage.local.get({
    totalBlocked: 0,
    totalLocalSaved: 0,
  });
  await chrome.storage.local.set({
    totalBlocked: totalBlocked + n,
    totalLocalSaved: totalLocalSaved + localSaved,
  });
}

const handlers = {
  async judge(msg) {
    const { apiKey, baseUrl, model } = await getSettings();
    const { xFeedbackExamples = [] } = await chrome.storage.local.get({ xFeedbackExamples: [] });
    const t0 = performance.now();
    const result = await judgeCandidates({
      apiKey,
      baseUrl,
      model,
      page: msg.page,
      candidates: msg.candidates,
      feedback: xFeedbackExamples,
    });
    return { ...result, latencyMs: Math.round(performance.now() - t0) };
  },

  async blocked(msg, sender) {
    const count = msg.count || 0;
    const localSaved = msg.localSaved || 0;
    const tabId = sender.tab?.id;
    if (tabId != null && count > 0) {
      const next = (badgeCounts.get(tabId) ?? 0) + count;
      badgeCounts.set(tabId, next);
      await setBadge(tabId, next);
    }
    if (count > 0 || localSaved > 0) {
      await addToTotal(count, localSaved);
    }
    return { ok: true };
  },

  async resetBadge(_msg, sender) {
    const tabId = sender.tab?.id;
    if (tabId != null) {
      badgeCounts.delete(tabId);
      await setBadge(tabId, 0);
    }
    return { ok: true };
  },

  async testKey() {
    const { apiKey, baseUrl, model } = await getSettings();
    const t0 = performance.now();
    const result = await testConnection({ apiKey, baseUrl, model });
    return { model: result.model, latencyMs: Math.round(performance.now() - t0) };
  },
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const handler = handlers[msg?.type];
  if (!handler) {
    sendResponse({ error: `Unknown message type: ${msg?.type}` });
    return false;
  }
  handler(msg, sender)
    .then(sendResponse)
    .catch((err) => sendResponse({ error: err?.message ?? String(err) }));
  return true; // keep the channel open for the async response
});
