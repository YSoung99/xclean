// X (Twitter) Ad & Promotional Account Blocker / Flagger powered by Jev.
// Active only on x.com / twitter.com.
(() => {
  if (window.__tsabLoaded) return;
  window.__tsabLoaded = true;

  const DEFAULTS = { apiKey: "", enabled: true, threshold: 0.7, mode: "remove", toast: true };
  const MAX_PER_BATCH = 30;
  const DEBOUNCE_MS = 600;
  const MAX_FEEDBACK = 12;
  const OWN_ATTR = "data-tsab";
  const REPORT_ATTR = "data-tsab-report";
  const X_SELECTOR = 'article[data-testid="tweet"], [data-testid="UserCell"]';
  const X_PROMO_RE = /^(ad|promoted|광고|프로모션|sponsored)$/i;

  const settings = { ...DEFAULTS };
  let xFlagged = {}; // handle (lowercase, no @) -> { p, forceHide }
  let xIgnored = {}; // handle (lowercase, no @) -> true
  let xFeedback = []; // [{ verdict: "ad"|"not_ad", author_handle, text, card_text, external_links }]
  let judged = new WeakSet();
  const pending = new Set();
  let timer = null;
  let busy = false;
  let removedOnPage = 0;
  let lastError = null;

  // ---------- storage ----------

  async function loadXState() {
    try {
      const data = await chrome.storage.local.get({
        xFlaggedAccounts: {},
        xIgnoredAccounts: {},
        xFeedbackExamples: [],
      });
      xFlagged = data.xFlaggedAccounts || {};
      xIgnored = data.xIgnoredAccounts || {};
      xFeedback = Array.isArray(data.xFeedbackExamples) ? data.xFeedbackExamples : [];
    } catch {
      // ignore storage errors
    }
  }

  function saveXState() {
    chrome.storage.local
      .set({
        xFlaggedAccounts: xFlagged,
        xIgnoredAccounts: xIgnored,
        xFeedbackExamples: xFeedback,
      })
      .catch(() => {});
  }

  function recordFeedback(verdict, desc) {
    if (!desc) return;
    const entry = {
      verdict,
      author_handle: desc.author_handle,
      author_name: desc.author_name,
      text: desc.text ? desc.text.slice(0, 200) : undefined,
      card_text: desc.card_text ? desc.card_text.slice(0, 120) : undefined,
      external_links: desc.external_links,
    };
    for (const k of Object.keys(entry)) if (entry[k] === undefined) delete entry[k];
    // Replace prior entry for the same handle+text if present
    xFeedback = xFeedback.filter(
      (f) => !(f.author_handle && f.author_handle === entry.author_handle && f.text === entry.text),
    );
    xFeedback.push(entry);
    if (xFeedback.length > MAX_FEEDBACK) xFeedback = xFeedback.slice(-MAX_FEEDBACK);
    saveXState();
  }

  // ---------- DOM helpers ----------

  function isVisible(el) {
    if (!el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return false;
    const cs = getComputedStyle(el);
    return cs.display !== "none" && cs.visibility !== "hidden";
  }

  function isOurs(el) {
    return !!el.closest?.(`[${OWN_ATTR}]`);
  }

  function hostOf(url) {
    try {
      return new URL(url, location.href).hostname.replace(/^www\./, "");
    } catch {
      return "";
    }
  }

  function extractXHandle(el) {
    const nameBlock = el.querySelector('[data-testid="User-Name"]') || el;
    const textMatch = (nameBlock.innerText || "").match(/@([A-Za-z0-9_]{1,20})/);
    if (textMatch) return textMatch[1].toLowerCase();
    for (const a of el.querySelectorAll('a[href^="/"]')) {
      const href = a.getAttribute("href") || "";
      const m = href.match(/^\/([A-Za-z0-9_]{1,20})(?:\/)?$/);
      if (m && !["home", "explore", "notifications", "messages", "i", "search", "settings"].includes(m[1].toLowerCase())) {
        return m[1].toLowerCase();
      }
    }
    return "";
  }

  function hasXPromotedLabel(el) {
    for (const span of el.querySelectorAll("span")) {
      if (span.children.length > 0) continue;
      const t = (span.textContent || "").trim();
      if (t && t.length <= 16 && X_PROMO_RE.test(t)) return t;
    }
    return undefined;
  }

  function acceptable(el) {
    if (!el || !el.isConnected || isOurs(el)) return false;
    if (judged.has(el)) return false;
    if (!isVisible(el)) return false;
    return true;
  }

  function describeX(el) {
    const isTweet = el.matches?.('article[data-testid="tweet"]');
    const handle = extractXHandle(el);
    const nameEl = el.querySelector('[data-testid="User-Name"]');
    const authorName = (nameEl?.innerText || "").split("\n")[0]?.trim().slice(0, 80) || undefined;
    const tweetText = (el.querySelector('[data-testid="tweetText"]')?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 400);
    const fallbackText = !tweetText ? (el.innerText || "").replace(/\s+/g, " ").trim().slice(0, 320) : "";
    const cardText = (el.querySelector('[data-testid="card.wrapper"]')?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 180) || undefined;
    const promotedLabel = hasXPromotedLabel(el);

    const linkTexts = [];
    for (const a of el.querySelectorAll("a[href]")) {
      const href = a.getAttribute("href") || "";
      const txt = (a.innerText || "").trim();
      if (href.startsWith("http") && !/^https?:\/\/(x\.com|twitter\.com)\//i.test(href)) {
        const host = hostOf(href);
        const label = txt && txt.length <= 60 ? txt : host;
        if (label && !linkTexts.includes(label)) linkTexts.push(label);
      } else if (/^https?:\/\//i.test(txt) || /\.(com|kr|co|ng|ly|me|io|net|shop|store)\b/i.test(txt)) {
        if (txt.length <= 60 && !linkTexts.includes(txt)) linkTexts.push(txt);
      }
      if (linkTexts.length >= 6) break;
    }

    const c = {
      kind: isTweet ? "tweet" : "user_cell",
      author_name: authorName,
      author_handle: handle ? `@${handle}` : undefined,
      promoted_label: promotedLabel,
      text: tweetText || fallbackText || undefined,
      card_text: cardText,
      external_links: linkTexts.length ? linkTexts : undefined,
      has_media: Boolean(el.querySelector('[data-testid="tweetPhoto"], video')) || undefined,
    };
    for (const k of Object.keys(c)) if (c[k] === undefined) delete c[k];
    return c;
  }

  // ---------- UI & feedback actions ----------

  function showToast(msg) {
    if (!settings.toast) return;
    let host = document.getElementById("tsab-toast");
    if (!host) {
      host = document.createElement("div");
      host.id = "tsab-toast";
      host.setAttribute(OWN_ATTR, "");
      Object.assign(host.style, {
        position: "fixed", right: "16px", bottom: "16px", zIndex: "2147483647",
        background: "#0f172a", color: "#f8fafc", font: "13px/1.4 system-ui, sans-serif",
        padding: "10px 14px", borderRadius: "10px", boxShadow: "0 8px 24px rgba(0,0,0,.35)",
        transition: "opacity .3s", opacity: "0", pointerEvents: "none", maxWidth: "340px",
      });
      document.documentElement.appendChild(host);
    }
    host.textContent = msg;
    host.style.opacity = "1";
    clearTimeout(host._t);
    host._t = setTimeout(() => (host.style.opacity = "0"), 2400);
  }

  function makeMiniBtn(label, onClick) {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute(OWN_ATTR, "");
    b.textContent = label;
    Object.assign(b.style, {
      marginLeft: "6px", padding: "1px 6px", borderRadius: "4px", border: "1px solid rgba(255,255,255,.35)",
      background: "rgba(255,255,255,.15)", color: "inherit", font: "600 11px system-ui, sans-serif", cursor: "pointer",
    });
    b.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick();
    });
    return b;
  }

  function clearXUi(el) {
    el.style.outline = "";
    el.style.outlineOffset = "";
    el.style.display = "";
    el.style.overflow = "";
    el.style.maxHeight = "";
    el.style.transformOrigin = "";
    el.querySelectorAll(`[${OWN_ATTR}]:not([${REPORT_ATTR}])`).forEach((n) => n.remove());
    const prev = el.previousElementSibling;
    if (prev?.hasAttribute?.(OWN_ATTR)) prev.remove();
  }

  function animateHideX(el, bar) {
    const finish = () => {
      if (!el.isConnected) return;
      el.style.outline = "";
      el.style.outlineOffset = "";
      el.style.overflow = "";
      el.style.maxHeight = "";
      el.style.transformOrigin = "";
      el.style.display = "none";
      if (!bar.isConnected && el.parentElement) {
        el.parentElement.insertBefore(bar, el);
        if (typeof bar.animate === "function") {
          bar.animate(
            [
              { opacity: 0, transform: "translateY(-4px)" },
              { opacity: 1, transform: "translateY(0)" },
            ],
            { duration: 200, easing: "ease-out" },
          );
        }
      }
    };

    if (document.hidden || typeof el.animate !== "function") {
      finish();
      return;
    }

    const failSafe = setTimeout(finish, 1800);
    const startHeight = el.getBoundingClientRect().height || 180;
    el.style.outline = "2px solid #e11d48";
    el.style.outlineOffset = "-2px";
    el.style.transformOrigin = "center center";

    const pulse = el.animate(
      [
        { boxShadow: "0 0 0 0 rgba(225,29,72,.65)", outlineColor: "#e11d48", backgroundColor: "rgba(225,29,72,.08)" },
        { boxShadow: "0 0 0 10px rgba(225,29,72,0)", outlineColor: "#fb7185", backgroundColor: "rgba(225,29,72,.16)" },
      ],
      { duration: 380, iterations: 2, easing: "ease-out" },
    );

    pulse.finished
      .catch(() => {})
      .then(() => {
        if (!el.isConnected) return;
        el.style.overflow = "hidden";
        const shrink = el.animate(
          [
            { maxHeight: `${startHeight}px`, transform: "scale(1)", opacity: 1 },
            { maxHeight: `${startHeight}px`, transform: "scale(1.02)", opacity: 0.9, offset: 0.2 },
            { maxHeight: "0px", transform: "scale(0.92)", opacity: 0 },
          ],
          { duration: 340, easing: "cubic-bezier(.4,0,.2,1)", fill: "forwards" },
        );
        return shrink.finished.catch(() => {});
      })
      .then(() => {
        clearTimeout(failSafe);
        finish();
      });
  }

  function attachReportButton(el) {
    if (!el.isConnected || el.querySelector(`[${REPORT_ATTR}]`)) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute(OWN_ATTR, "");
    btn.setAttribute(REPORT_ATTR, "");
    btn.title = "광고/홍보 계정으로 신고 (Jev 학습 반영)";
    btn.textContent = "🚩 광고";

    const actionBar = el.querySelector('[role="group"]:last-of-type') || el.querySelector('[role="group"]');
    if (actionBar) {
      Object.assign(btn.style, {
        display: "inline-flex", alignItems: "center", gap: "3px", flexShrink: "0", alignSelf: "center",
        marginLeft: "8px", padding: "2px 8px", borderRadius: "999px",
        border: "1px solid rgba(225, 29, 72, 0.45)", background: "rgba(225, 29, 72, 0.12)",
        color: "#f43f5e", font: "600 11px/1.3 system-ui, sans-serif", cursor: "pointer",
        transition: "background .15s, color .15s",
      });
      btn.addEventListener("mouseenter", () => {
        btn.style.background = "#e11d48";
        btn.style.color = "#fff";
      });
      btn.addEventListener("mouseleave", () => {
        btn.style.background = "rgba(225, 29, 72, 0.12)";
        btn.style.color = "#f43f5e";
      });
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        reportAdElement(el);
      });
      actionBar.appendChild(btn);
    } else {
      el.style.position ||= "relative";
      Object.assign(btn.style, {
        position: "absolute", top: "8px", right: "12px", zIndex: "2147483645",
        padding: "2px 8px", borderRadius: "999px",
        border: "1px solid rgba(225, 29, 72, 0.55)", background: "rgba(225, 29, 72, 0.15)",
        color: "#f43f5e", font: "600 11px/1.3 system-ui, sans-serif", cursor: "pointer",
      });
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        reportAdElement(el);
      });
      el.appendChild(btn);
    }
  }

  function reportAdElement(el, p = 1.0) {
    const desc = describeX(el);
    const handle = (desc.author_handle || "").replace(/^@/, "").toLowerCase() || extractXHandle(el);
    recordFeedback("ad", desc);
    const forceHide = settings.mode !== "highlight";
    if (handle) {
      xFlagged[handle] = { p, forceHide };
      delete xIgnored[handle];
      saveXState();
      document.querySelectorAll(X_SELECTOR).forEach((node) => {
        if (extractXHandle(node) === handle) {
          judged.add(node);
          actX(node, p, { author_handle: `@${handle}` }, { forceHide, accountBlocked: true });
        }
      });
    } else {
      judged.add(el);
      actX(el, p, desc, { forceHide, accountBlocked: true });
    }
    removedOnPage += 1;
    chrome.runtime.sendMessage({ type: "blocked", count: 1 }).catch(() => {});
    showToast(`🚩 ${handle ? `@${handle}` : "트윗"} 광고 계정으로 등록 · Jev 학습 반영!`);
  }

  function blockAccount(handle, p, el) {
    if (el) recordFeedback("ad", describeX(el));
    if (!handle) return;
    xFlagged[handle] = { p, forceHide: true };
    delete xIgnored[handle];
    saveXState();
    document.querySelectorAll(X_SELECTOR).forEach((node) => {
      if (extractXHandle(node) === handle) {
        actX(node, p, { author_handle: `@${handle}` }, { forceHide: true, accountBlocked: true });
      }
    });
    showToast(`🚫 @${handle} 계정 전체 차단 · Jev 학습 반영!`);
  }

  function ignoreHandle(handle, elForFeedback) {
    if (elForFeedback) {
      recordFeedback("not_ad", describeX(elForFeedback));
    }
    if (handle) {
      xIgnored[handle] = true;
      delete xFlagged[handle];
      saveXState();
      document.querySelectorAll(X_SELECTOR).forEach((node) => {
        if (extractXHandle(node) === handle) {
          clearXUi(node);
          attachReportButton(node);
        }
      });
      showToast(`✅ @${handle} 정상 계정으로 저장 · Jev 학습 반영!`);
    } else if (elForFeedback) {
      clearXUi(elForFeedback);
      attachReportButton(elForFeedback);
      showToast(`✅ 정상 트윗으로 피드백 저장 · Jev 학습 반영!`);
    }
  }

  function markUncertainX(el, p, desc) {
    if (!el.isConnected) return false;
    const handle = (desc?.author_handle || "").replace(/^@/, "").toLowerCase() || extractXHandle(el);
    clearXUi(el);
    const pct = `${(p * 100).toFixed(0)}%`;
    el.style.outline = "2px dashed #f59e0b";
    el.style.outlineOffset = "-2px";
    el.style.position ||= "relative";

    const bar = document.createElement("div");
    bar.setAttribute(OWN_ATTR, "");
    Object.assign(bar.style, {
      display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px",
      padding: "5px 12px", margin: "4px 12px 0", borderRadius: "8px",
      background: "rgba(245, 158, 11, 0.14)", color: "#d97706",
      border: "1px solid rgba(245, 158, 11, 0.4)", font: "600 11.5px/1.3 system-ui, sans-serif",
    });
    const left = document.createElement("span");
    left.textContent = `⚠️ 광고 애매함 (${handle ? `@${handle} · ` : ""}${pct}) — 광고인가요?`;
    const right = document.createElement("span");
    right.appendChild(makeMiniBtn("광고 맞음", () => reportAdElement(el, Math.max(p, 0.9))));
    right.appendChild(makeMiniBtn("아님", () => ignoreHandle(handle, el)));
    bar.append(left, right);
    el.parentElement?.insertBefore(bar, el);
    return true;
  }

  function actX(el, p, desc, opts = {}) {
    if (!el.isConnected) return false;
    const { forceHide = false, accountBlocked = false } = opts;
    const handle = (desc?.author_handle || "").replace(/^@/, "").toLowerCase() || extractXHandle(el);
    clearXUi(el);
    const pct = `${(p * 100).toFixed(0)}%`;
    const who = handle ? `@${handle}` : "광고 의심";
    const shouldHide = forceHide || settings.mode !== "highlight";

    if (shouldHide) {
      const bar = document.createElement("div");
      bar.setAttribute(OWN_ATTR, "");
      Object.assign(bar.style, {
        display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px",
        padding: "8px 14px", margin: "4px 12px", borderRadius: "8px",
        background: "rgba(225, 29, 72, 0.12)", color: "#e11d48",
        border: "1px solid rgba(225, 29, 72, 0.3)", font: "600 12px/1.3 system-ui, sans-serif",
      });
      const left = document.createElement("span");
      left.textContent = accountBlocked
        ? `🧹 차단된 광고 계정 (${who})`
        : `🧹 광고 의심 숨김 (${who} · ${pct})`;
      const right = document.createElement("span");
      right.appendChild(makeMiniBtn("보기", () => {
        el.style.display = "";
        bar.remove();
      }));
      if (handle && !accountBlocked) {
        right.appendChild(makeMiniBtn("계정 차단", () => blockAccount(handle, p, el)));
      }
      right.appendChild(makeMiniBtn("광고 아님", () => ignoreHandle(handle, el)));
      bar.append(left, right);
      animateHideX(el, bar);
    } else {
      el.style.outline = "2px solid #e11d48";
      el.style.outlineOffset = "-2px";
      el.style.position ||= "relative";
      const bar = document.createElement("div");
      bar.setAttribute(OWN_ATTR, "");
      Object.assign(bar.style, {
        display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px",
        padding: "5px 12px", margin: "4px 12px 0", borderRadius: "8px",
        background: "#e11d48", color: "#fff",
        font: "600 11.5px/1.3 system-ui, sans-serif",
      });
      const left = document.createElement("span");
      left.textContent = accountBlocked
        ? `🚫 광고 계정 (${who})`
        : `🚫 광고 의심 ${pct} (${who})`;
      const right = document.createElement("span");
      if (handle) {
        right.appendChild(makeMiniBtn("계정 숨기기", () => blockAccount(handle, p, el)));
      }
      right.appendChild(makeMiniBtn("광고 아님", () => ignoreHandle(handle, el)));
      bar.append(left, right);
      el.parentElement?.insertBefore(bar, el);
    }
    console.debug("[tsab-x] ad", p.toFixed(2), desc);
    return true;
  }

  // ---------- scanning & batching ----------

  function collectCandidates(root) {
    const scope = root.nodeType === Node.ELEMENT_NODE ? root : document.body;
    if (!scope) return [];
    const found = new Set();
    if (scope.matches?.(X_SELECTOR)) found.add(scope);
    const closest = scope.closest?.(X_SELECTOR);
    if (closest) found.add(closest);
    scope.querySelectorAll(X_SELECTOR).forEach((el) => found.add(el));

    const toJudge = [];
    for (const el of found) {
      if (isVisible(el)) attachReportButton(el);
      if (!acceptable(el)) continue;
      const handle = extractXHandle(el);
      if (handle && xIgnored[handle]) {
        judged.add(el);
        continue;
      }
      if (handle && xFlagged[handle]) {
        judged.add(el);
        const info = xFlagged[handle];
        actX(el, info.p ?? 0.9, { author_handle: `@${handle}` }, { forceHide: Boolean(info.forceHide), accountBlocked: true });
        continue;
      }
      toJudge.push(el);
    }
    return toJudge;
  }

  async function flush() {
    timer = null;
    if (busy) {
      schedule();
      return;
    }
    if (!settings.enabled || !settings.apiKey) {
      pending.clear();
      return;
    }
    const els = [...pending].filter(acceptable).slice(0, MAX_PER_BATCH);
    els.forEach((el) => pending.delete(el));
    if (pending.size) pending.forEach((el) => !acceptable(el) && pending.delete(el));
    if (!els.length) return;

    busy = true;
    try {
      els.forEach((el) => judged.add(el));
      const candidates = els.map(describeX);
      const page = { host: location.hostname, title: (document.title || "").slice(0, 120) };
      const res = await chrome.runtime.sendMessage({ type: "judge", page, candidates });
      if (!res || res.error) {
        lastError = res?.error ?? "No response from the service worker";
        console.warn("[tsab-x]", lastError);
        return;
      }
      lastError = null;
      let hits = 0;
      const uncertainFloor = Math.max(0.45, settings.threshold - 0.2);
      res.probabilities.forEach((p, i) => {
        if (p >= settings.threshold) {
          if (actX(els[i], p, candidates[i])) hits++;
        } else if (p >= uncertainFloor) {
          markUncertainX(els[i], p, candidates[i]);
        }
      });
      if (hits) {
        removedOnPage += hits;
        chrome.runtime.sendMessage({ type: "blocked", count: hits }).catch(() => {});
        showToast(`🧹 광고 계정 ${hits}건 ${settings.mode === "highlight" ? "표시" : "숨김"} · ${candidates.length}건 검사 · ${res.latencyMs}ms`);
      }
    } catch (err) {
      lastError = err?.message ?? String(err);
      console.warn("[tsab-x]", err);
    } finally {
      busy = false;
      if (pending.size) schedule();
    }
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(flush, DEBOUNCE_MS);
  }

  function scan(root = document.body) {
    if (!root) return;
    for (const el of collectCandidates(root)) pending.add(el);
    if (pending.size) schedule();
  }

  // ---------- wiring ----------

  const observer = new MutationObserver((mutations) => {
    if (!settings.enabled) return;
    for (const m of mutations) {
      if (m.type === "childList") {
        for (const n of m.addedNodes) if (n.nodeType === Node.ELEMENT_NODE && !isOurs(n)) scan(n);
      }
    }
  });

  function start() {
    scan(document.body);
    observer.observe(document.documentElement, { childList: true, subtree: true });
    let scrollT = null;
    addEventListener("scroll", () => {
      clearTimeout(scrollT);
      scrollT = setTimeout(() => scan(document.body), 400);
    }, { passive: true });
  }

  Promise.all([chrome.storage.sync.get(DEFAULTS), loadXState()]).then(([s]) => {
    Object.assign(settings, s);
    if (document.readyState === "loading") addEventListener("DOMContentLoaded", start, { once: true });
    else start();
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "sync") {
      for (const [k, { newValue }] of Object.entries(changes)) if (k in DEFAULTS) settings[k] = newValue;
      if (changes.enabled?.newValue || changes.apiKey?.newValue) scan(document.body);
    } else if (areaName === "local") {
      if (changes.xFlaggedAccounts) xFlagged = changes.xFlaggedAccounts.newValue || {};
      if (changes.xIgnoredAccounts) xIgnored = changes.xIgnoredAccounts.newValue || {};
      if (changes.xFeedbackExamples) xFeedback = changes.xFeedbackExamples.newValue || [];
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "getStats") {
      sendResponse({ removedOnPage, pending: pending.size, lastError });
    } else if (msg?.type === "rescan") {
      judged = new WeakSet();
      document.querySelectorAll(X_SELECTOR).forEach(clearXUi);
      scan(document.body);
      sendResponse({ ok: true, pending: pending.size });
    }
    return false;
  });
})();
