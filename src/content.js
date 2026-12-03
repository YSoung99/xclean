// XClean — AI Ad & Promotional Account Filter for X (x.com / twitter.com).
// Note: X enforces Trusted Types CSP, so never use innerHTML/outerHTML here.
(() => {
  if (window.__xcleanLoaded) return;
  window.__xcleanLoaded = true;

  const DEFAULTS = {
    apiKey: "",
    enabled: true,
    threshold: 0.7,
    mode: "remove",
    toast: true,
    showPreview: true,
    localFastFilter: true,
    blockAffiliateDomains: true,
  };
  const MAX_PER_BATCH = 30;
  const DEBOUNCE_MS = 600;
  const FAST_DEBOUNCE_MS = 250;
  const MUTATION_DEBOUNCE_MS = 120;
  const ORPHAN_DEBOUNCE_MS = 150;
  const PALETTE_TTL_MS = 3000;
  const MAX_FEEDBACK = 12;
  const MAX_CACHE = 500;
  const BURST_WINDOW_MS = 5000;
  const BURST_LIMIT = 18;
  const BURST_COOLDOWN_MS = 8000;
  const OWN_ATTR = "data-xclean";
  const REPORT_ATTR = "data-xclean-report";
  const X_SELECTOR = 'article[data-testid="tweet"]';
  const X_PROMO_RE = /^(ad|promoted|광고|프로모션|sponsored)$/i;
  const SVG_NS = "http://www.w3.org/2000/svg";
  const SESSION_KEY = "xcleanSessionVerdicts";
  const MAX_SESSION_VERDICTS = 300;
  const SESSION_SAVE_MS = 1000;

  const RESERVED_X_PATHS = new Set([
    "home",
    "explore",
    "notifications",
    "messages",
    "i",
    "search",
    "settings",
    "compose",
    "lists",
    "bookmarks",
    "communities",
    "jobs",
    "premium",
    "verified-choose",
    "grok",
    "tos",
    "privacy",
    "login",
    "logout",
    "signup",
    "hashtag",
    "intent",
    "share",
  ]);

  const AFFILIATE_DOMAIN_RE =
    /(?:^|[\s(\["'/@.])(coupa\.ng|link\.coupang\.com|s\.click\.aliexpress\.com|a\.aliexpress\.com|amzn\.to|app\.ac)(?=$|[\s)\]/"'?,!])/i;
  const AFFILIATE_TEXT_PATTERNS = ["쿠팡 파트너스", "쿠팡파트너스"];

  const settings = { ...DEFAULTS };
  let xFlagged = {}; // handle (lowercase, no @) -> { p, forceHide, reason? }
  let xIgnored = {}; // handle (lowercase, no @) -> true
  let xCustomKeywords = []; // string[]
  let xFeedback = []; // [{ verdict: "ad"|"not_ad", author_handle, author_name, text, card_text, external_links }]

  let judged = new WeakSet();
  const pending = new Set();
  const verdictCache = new Map(); // tweetKey -> { action: "ad"|"uncertain"|"ok", p, reason?, source, handle }
  let descCache = new WeakMap(); // tweet element -> describeX() result from collectCandidates, reused by flush
  const countedKeys = new Set();
  const revealedKeys = new Set();
  const silentHideTimestamps = [];

  let timer = null;
  let busy = false;
  let removedOnPage = 0;
  let localSavedOnPage = 0;
  let lastError = null;
  let lastHref = location.href;
  let burstPauseUntil = 0;
  let hasFlushedOnPage = false;
  let cachedPrimaryColumn = null;
  let paletteCache = null;
  let paletteCachedAt = 0;
  let sessionSaveTimer = null;
  let mutationTimer = null;
  let orphanTimer = null;
  const mutationRoots = new Set();

  // ---------- storage ----------

  async function loadXState() {
    try {
      const data = await chrome.storage.local.get({
        xFlaggedAccounts: {},
        xIgnoredAccounts: {},
        xCustomKeywords: [],
        xFeedbackExamples: [],
      });
      xFlagged = data.xFlaggedAccounts || {};
      xIgnored = data.xIgnoredAccounts || {};
      xCustomKeywords = Array.isArray(data.xCustomKeywords) ? data.xCustomKeywords : [];
      xFeedback = Array.isArray(data.xFeedbackExamples) ? data.xFeedbackExamples : [];
    } catch {
      // ignore storage errors
    }
  }

  function saveLocalKeys(patch) {
    chrome.storage.local.set(patch).catch(() => {});
  }

  // Session verdict cache: AI verdicts only (local hits are 0ms anyway), compact entries
  // without bulky preview objects, so a reload in the same browser session skips re-judging.
  async function readSessionVerdicts() {
    try {
      if (!chrome.storage.session?.get) return [];
      const data = await chrome.storage.session.get({ [SESSION_KEY]: [] });
      return Array.isArray(data?.[SESSION_KEY]) ? data[SESSION_KEY] : [];
    } catch {
      return [];
    }
  }

  function hydrateSessionVerdicts(entries) {
    const uncertainFloor = Math.max(0.45, settings.threshold - 0.2);
    for (const item of entries) {
      if (!Array.isArray(item) || typeof item[0] !== "string" || !item[1]) continue;
      const [key, v] = item;
      if (v.source !== "ai" || typeof v.p !== "number" || verdictCache.has(key)) continue;
      // Re-derive the action in case the threshold changed since the verdict was stored.
      const action = v.p >= settings.threshold ? "ad" : v.p >= uncertainFloor ? "uncertain" : "ok";
      const reason = action === "ad" ? v.reason || `AI ${(v.p * 100).toFixed(0)}%` : undefined;
      setCachedVerdict(
        key,
        { action, p: v.p, reason, source: "ai", handle: v.handle || "", fromSession: true },
        { persist: false },
      );
    }
  }

  function saveSessionVerdicts() {
    sessionSaveTimer = null;
    try {
      const entries = [];
      for (const [key, v] of verdictCache) {
        if (v.source !== "ai") continue;
        const compact = { action: v.action, p: v.p, reason: v.reason, source: v.source, handle: v.handle };
        for (const k of Object.keys(compact)) if (compact[k] === undefined) delete compact[k];
        entries.push([key, compact]);
      }
      chrome.storage.session?.set?.({ [SESSION_KEY]: entries.slice(-MAX_SESSION_VERDICTS) })?.catch?.(() => {});
    } catch {
      // session storage unavailable
    }
  }

  function scheduleSessionSave() {
    if (sessionSaveTimer || !chrome.storage.session?.set) return;
    sessionSaveTimer = setTimeout(saveSessionVerdicts, SESSION_SAVE_MS);
  }

  function clearSessionVerdicts() {
    clearTimeout(sessionSaveTimer);
    sessionSaveTimer = null;
    try {
      chrome.storage.session?.remove?.(SESSION_KEY)?.catch?.(() => {});
    } catch {
      // session storage unavailable
    }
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
    xFeedback = xFeedback.filter(
      (f) => !(f.author_handle && f.author_handle === entry.author_handle && f.text === entry.text),
    );
    xFeedback.push(entry);
    if (xFeedback.length > MAX_FEEDBACK) xFeedback = xFeedback.slice(-MAX_FEEDBACK);
    saveLocalKeys({ xFeedbackExamples: xFeedback });
  }

  // ---------- cache, profile & local filter ----------

  function getCurrentProfileHandle() {
    try {
      const m = location.pathname.match(
        /^\/([A-Za-z0-9_]{1,20})(?:\/(?:with_replies|highlights|articles|media|likes)?)?\/?$/,
      );
      if (!m) return "";
      const handle = m[1].toLowerCase();
      return RESERVED_X_PATHS.has(handle) ? "" : handle;
    } catch {
      return "";
    }
  }

  function getTweetKey(el, desc) {
    const statusLink = el.querySelector('a[href*="/status/"]')?.getAttribute("href") || "";
    const idMatch = statusLink.match(/\/status\/(\d+)/);
    if (idMatch) return `id:${idMatch[1]}`;
    const handle = (desc?.author_handle || "").replace(/^@/, "").toLowerCase() || extractXHandle(el);
    const snippet = (desc?.text || "").slice(0, 80);
    if (!handle && !snippet) return "";
    return `u:${handle}:${snippet}`;
  }

  function setCachedVerdict(key, entry, { persist = true } = {}) {
    if (!key) return;
    if (verdictCache.has(key)) {
      verdictCache.delete(key);
    } else if (verdictCache.size >= MAX_CACHE) {
      const oldest = verdictCache.keys().next().value;
      if (oldest !== undefined) verdictCache.delete(oldest);
    }
    verdictCache.set(key, entry);
    if (persist && entry.source === "ai") scheduleSessionSave();
  }

  function purgeCacheBy(predicate) {
    let purged = false;
    for (const [k, v] of verdictCache.entries()) {
      if (predicate(v, k)) {
        verdictCache.delete(k);
        purged = true;
      }
    }
    if (purged) scheduleSessionSave();
  }

  function countOnce(key, { localSaved = false } = {}) {
    if (key && countedKeys.has(key)) return false;
    if (key) countedKeys.add(key);
    removedOnPage += 1;
    if (localSaved) localSavedOnPage += 1;
    chrome.runtime.sendMessage({ type: "blocked", count: 1, localSaved: localSaved ? 1 : 0 }).catch(() => {});
    return true;
  }

  function checkLocalFilter(desc) {
    if (!settings.localFastFilter || !desc) return null;
    if (desc.promoted_label) {
      return { p: 1.0, reason: `공식 ${desc.promoted_label}`, source: "local" };
    }
    const haystackRaw = [
      desc.author_name,
      desc.author_handle,
      desc.text,
      desc.card_text,
      ...(desc.external_links || []),
    ]
      .filter(Boolean)
      .join(" ");
    const haystack = haystackRaw.toLowerCase();

    for (const rawKw of xCustomKeywords) {
      const kw = (rawKw || "").trim();
      if (kw && haystack.includes(kw.toLowerCase())) {
        return { p: 1.0, reason: `키워드: ${kw.slice(0, 24)}`, source: "local" };
      }
    }

    if (settings.blockAffiliateDomains) {
      const domainMatch = haystackRaw.match(AFFILIATE_DOMAIN_RE);
      if (domainMatch) {
        return { p: 0.96, reason: `제휴 링크 (${domainMatch[1].toLowerCase()})`, source: "local" };
      }
      for (const pat of AFFILIATE_TEXT_PATTERNS) {
        if (haystack.includes(pat.toLowerCase())) {
          return { p: 0.96, reason: `제휴 링크 (${pat})`, source: "local" };
        }
      }
    }
    return null;
  }

  // ---------- DOM & theme helpers ----------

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

  function getThemePalette() {
    const now = Date.now();
    if (paletteCache && now - paletteCachedAt < PALETTE_TTL_MS) return paletteCache;
    paletteCache = computeThemePalette();
    paletteCachedAt = now;
    return paletteCache;
  }

  function computeThemePalette() {
    let dark = true;
    try {
      const bg = getComputedStyle(document.body || document.documentElement).backgroundColor;
      const m = bg && bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/);
      if (m) {
        const alpha = m[4] === undefined ? 1 : Number(m[4]);
        if (alpha > 0.1) {
          const lum = 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
          dark = lum < 128;
        }
      }
    } catch {
      // default dark
    }
    if (dark) {
      return {
        dark: true,
        surface: "#16181c",
        border: "#2f3336",
        text: "#e7e9ea",
        muted: "#71767b",
        btnBg: "rgba(239, 243, 244, 0.08)",
        btnHover: "rgba(239, 243, 244, 0.16)",
        btnBorder: "rgba(239, 243, 244, 0.18)",
      };
    }
    return {
      dark: false,
      surface: "#f7f9f9",
      border: "#eff3f4",
      text: "#0f1419",
      muted: "#536471",
      btnBg: "rgba(15, 20, 25, 0.06)",
      btnHover: "rgba(15, 20, 25, 0.12)",
      btnBorder: "rgba(15, 20, 25, 0.14)",
    };
  }

  function makeSvgIcon(kind, size = 14, color = "currentColor") {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("fill", "none");
    svg.setAttribute("aria-hidden", "true");
    svg.style.flexShrink = "0";

    const addPath = (d, opts = {}) => {
      const p = document.createElementNS(SVG_NS, "path");
      p.setAttribute("d", d);
      if (opts.fill) {
        p.setAttribute("fill", color);
      } else {
        p.setAttribute("stroke", color);
        p.setAttribute("stroke-width", opts.width || "1.5");
        p.setAttribute("stroke-linecap", "round");
        p.setAttribute("stroke-linejoin", "round");
      }
      svg.appendChild(p);
    };

    if (kind === "flag") {
      addPath("M3.5 14V2.5");
      addPath("M3.5 2.5C5.2 1.8 6.8 3.2 8.5 3.2C10.2 3.2 11.6 2 13 2.5V8.5C11.6 8 10.2 9.2 8.5 9.2C6.8 9.2 5.2 7.8 3.5 8.5");
    } else if (kind === "shield") {
      addPath("M8 1.75L13.25 3.75V7.75C13.25 11.15 11.05 13.45 8 14.35C4.95 13.45 2.75 11.15 2.75 7.75V3.75L8 1.75Z");
      addPath("M6 8L7.4 9.4L10.3 6.5");
    } else if (kind === "alert") {
      const c = document.createElementNS(SVG_NS, "circle");
      c.setAttribute("cx", "8");
      c.setAttribute("cy", "8");
      c.setAttribute("r", "6");
      c.setAttribute("stroke", color);
      c.setAttribute("stroke-width", "1.5");
      svg.appendChild(c);
      addPath("M8 5.2V8.4M8 10.8H8.01");
    } else if (kind === "sparkle") {
      addPath("M8 1.5Q8 8 14.5 8Q8 8 8 14.5Q8 8 1.5 8Q8 8 8 1.5Z", { fill: true });
    }
    return svg;
  }

  function extractXHandle(el) {
    const nameBlock = el.querySelector('[data-testid="User-Name"]') || el;
    const textMatch = getCleanText(nameBlock, 400).match(/@([A-Za-z0-9_]{1,20})/);
    if (textMatch) return textMatch[1].toLowerCase();
    for (const a of el.querySelectorAll('a[href^="/"]')) {
      const href = a.getAttribute("href") || "";
      const m = href.match(/^\/([A-Za-z0-9_]{1,20})(?:\/)?$/);
      if (m && !RESERVED_X_PATHS.has(m[1].toLowerCase())) {
        return m[1].toLowerCase();
      }
    }
    return "";
  }

  function hasXPromotedLabel(el) {
    for (const span of el.querySelectorAll("span")) {
      if (span.children.length > 0 || isOurs(span)) continue;
      const t = (span.textContent || "").trim();
      if (t && t.length <= 16 && X_PROMO_RE.test(t)) return t;
    }
    return undefined;
  }

  function getPrimaryColumn() {
    if (!cachedPrimaryColumn || !cachedPrimaryColumn.isConnected) {
      cachedPrimaryColumn = document.querySelector('[data-testid="primaryColumn"]');
    }
    return cachedPrimaryColumn;
  }

  function isNearViewport(el) {
    const r = el.getBoundingClientRect();
    const vh = window.innerHeight || 900;
    return r.bottom >= -vh * 1.5 && r.top <= vh * 2.5;
  }

  function isInMainFeed(el) {
    if (!el || !el.matches?.(X_SELECTOR)) return false;
    if (el.closest?.('[data-testid="sidebarColumn"], aside, [data-testid="UserCell"]')) return false;
    const primary = getPrimaryColumn();
    if (primary && !primary.contains(el)) return false;
    return true;
  }

  function getCleanText(el, maxLen = 320) {
    if (!el) return "";
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const parts = [];
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (parent && isOurs(parent)) continue;
      const t = (node.nodeValue || "").trim();
      if (t) parts.push(t);
    }
    return parts.join(" ").replace(/\s+/g, " ").trim().slice(0, maxLen);
  }

  function acceptable(el) {
    if (!el || !el.isConnected || isOurs(el) || !isInMainFeed(el)) return false;
    if (judged.has(el)) return false;
    if (!isVisible(el)) return false;
    return true;
  }

  // Display name = User-Name text before the "@handle" part (textContent-based, no layout reflow).
  function extractAuthorName(el) {
    const nameText = getCleanText(el.querySelector('[data-testid="User-Name"]'), 200);
    return nameText.split(/\s*@[A-Za-z0-9_]{1,20}/)[0].trim().slice(0, 80);
  }

  function describeX(el) {
    const handle = extractXHandle(el);
    const authorName = extractAuthorName(el) || undefined;
    const tweetText = getCleanText(el.querySelector('[data-testid="tweetText"]'), 400);
    const fallbackText = !tweetText ? getCleanText(el, 320) : "";
    const cardText = getCleanText(el.querySelector('[data-testid="card.wrapper"]'), 180) || undefined;
    const promotedLabel = hasXPromotedLabel(el);

    const linkTexts = [];
    for (const a of el.querySelectorAll("a[href]")) {
      if (isOurs(a)) continue;
      const href = a.getAttribute("href") || "";
      const txt = (a.textContent || "").replace(/\s+/g, " ").trim();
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
      kind: "tweet",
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

  function isHttpUrl(url) {
    return typeof url === "string" && /^https?:\/\//i.test(url.trim());
  }

  function extractPreviewMeta(el, desc) {
    let avatar = "";
    for (const img of el.querySelectorAll('[data-testid="Tweet-User-Avatar"] img')) {
      if (isOurs(img)) continue;
      const src = (img.currentSrc || img.src || img.getAttribute("src") || "").trim();
      if (isHttpUrl(src) && !/\/emoji\//i.test(src)) {
        avatar = src;
        break;
      }
    }

    const authorName = desc?.author_name || extractAuthorName(el);
    const rawText =
      desc?.text ||
      getCleanText(el.querySelector('[data-testid="tweetText"]'), 400) ||
      desc?.card_text ||
      getCleanText(el.querySelector('[data-testid="card.wrapper"]'), 180);
    const text = rawText.replace(/\s+/g, " ").trim().slice(0, 140);

    const images = [];
    const pushImg = (rawSrc) => {
      if (images.length >= 4) return;
      const src = (rawSrc || "").trim();
      if (!isHttpUrl(src)) return;
      if (/\/emoji\//i.test(src) || /^data:image\/svg/i.test(src)) return;
      if (!images.includes(src)) images.push(src);
    };

    const mediaSelectors = [
      '[data-testid="tweetPhoto"] img',
      '[data-testid="videoComponent"] img',
      '[data-testid="previewInterstitial"] img',
      '[data-testid="card.wrapper"] img',
    ];
    for (const sel of mediaSelectors) {
      for (const img of el.querySelectorAll(sel)) {
        if (isOurs(img) || img.closest?.('[data-testid="Tweet-User-Avatar"]')) continue;
        pushImg(img.currentSrc || img.src || img.getAttribute("src"));
      }
    }
    for (const video of el.querySelectorAll("video[poster]")) {
      if (isOurs(video)) continue;
      pushImg(video.getAttribute("poster"));
    }

    return { avatar, authorName, text, images };
  }

  function showHoverPreview(src, anchorEl) {
    if (!isHttpUrl(src) || !anchorEl?.isConnected) return;
    let host = document.getElementById("xclean-hover-preview");
    if (!host) {
      host = document.createElement("div");
      host.id = "xclean-hover-preview";
      host.setAttribute(OWN_ATTR, "");
      Object.assign(host.style, {
        position: "fixed",
        zIndex: "2147483647",
        pointerEvents: "none",
        padding: "6px",
        borderRadius: "12px",
        background: "#16181c",
        border: "1px solid #2f3336",
        boxShadow: "0 14px 36px rgba(0, 0, 0, 0.55)",
        display: "none",
      });
      const img = document.createElement("img");
      img.alt = "";
      Object.assign(img.style, {
        display: "block",
        maxWidth: "240px",
        maxHeight: "240px",
        borderRadius: "8px",
        objectFit: "contain",
      });
      host.appendChild(img);
      document.documentElement.appendChild(host);
    }
    const img = host.querySelector("img");
    if (img) img.src = src;

    host.style.visibility = "hidden";
    host.style.display = "block";
    const r = anchorEl.getBoundingClientRect();
    const previewW = host.offsetWidth || 220;
    const previewH = host.offsetHeight || 220;
    const left = Math.max(8, Math.min(window.innerWidth - previewW - 8, r.left));
    const aboveTop = r.top - previewH - 8;
    const top =
      aboveTop >= 8 ? aboveTop : Math.max(8, Math.min(window.innerHeight - previewH - 8, r.bottom + 8));
    host.style.left = `${Math.round(left)}px`;
    host.style.top = `${Math.round(top)}px`;
    host.style.visibility = "visible";
  }

  function hideHoverPreview() {
    const host = document.getElementById("xclean-hover-preview");
    if (host) host.style.display = "none";
  }

  // ---------- UI & feedback actions ----------

  function showToast(msg) {
    if (!settings.toast) return;
    let host = document.getElementById("xclean-toast");
    if (!host) {
      host = document.createElement("div");
      host.id = "xclean-toast";
      host.setAttribute(OWN_ATTR, "");
      Object.assign(host.style, {
        position: "fixed",
        right: "18px",
        bottom: "18px",
        zIndex: "2147483647",
        display: "inline-flex",
        alignItems: "center",
        gap: "8px",
        background: "#16181c",
        color: "#e7e9ea",
        border: "1px solid #2f3336",
        font: '600 12.5px/1.35 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        padding: "9px 14px",
        borderRadius: "9999px",
        boxShadow: "0 10px 28px rgba(0,0,0,0.45)",
        transition: "opacity 0.24s ease, transform 0.24s ease",
        opacity: "0",
        transform: "translateY(6px)",
        pointerEvents: "none",
        maxWidth: "360px",
      });
      const icon = makeSvgIcon("sparkle", 14, "#1d9bf0");
      const label = document.createElement("span");
      host.append(icon, label);
      document.documentElement.appendChild(host);
    }
    const label = host.querySelector("span:last-child");
    if (label) label.textContent = msg;
    host.style.opacity = "1";
    host.style.transform = "translateY(0)";
    clearTimeout(host._t);
    host._t = setTimeout(() => {
      host.style.opacity = "0";
      host.style.transform = "translateY(6px)";
    }, 2500);
  }

  function makeMiniBtn(label, onClick, palette, tone = "neutral") {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute(OWN_ATTR, "");
    b.textContent = label;
    Object.assign(b.style, {
      padding: "4px 10px",
      borderRadius: "9999px",
      border: `1px solid ${palette.btnBorder}`,
      background: palette.btnBg,
      color: palette.text,
      font: '600 11.5px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      cursor: "pointer",
      whiteSpace: "nowrap",
      transition: "background-color 0.15s, border-color 0.15s, color 0.15s",
    });
    b.addEventListener("mouseenter", () => {
      if (tone === "danger") {
        b.style.background = "rgba(244, 33, 46, 0.16)";
        b.style.borderColor = "rgba(244, 33, 46, 0.45)";
        b.style.color = "#f4212e";
      } else if (tone === "ok") {
        b.style.background = "rgba(0, 186, 124, 0.16)";
        b.style.borderColor = "rgba(0, 186, 124, 0.45)";
        b.style.color = "#00ba7c";
      } else {
        b.style.background = palette.btnHover;
      }
    });
    b.addEventListener("mouseleave", () => {
      b.style.background = palette.btnBg;
      b.style.borderColor = palette.btnBorder;
      b.style.color = palette.text;
    });
    b.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick();
    });
    return b;
  }

  function removeReportButton(el) {
    el.querySelectorAll(`[${REPORT_ATTR}]`).forEach((n) => n.remove());
  }

  function cancelHideAnimation(el) {
    if (!el) return;
    if (typeof el._xcleanCancelHide === "function") {
      el._xcleanCancelHide();
      delete el._xcleanCancelHide;
    }
    el.getAnimations?.().forEach((a) => {
      try {
        a.cancel();
      } catch {
        // ignore
      }
    });
  }

  function clearXUi(el) {
    cancelHideAnimation(el);
    hideHoverPreview();
    el.style.outline = "";
    el.style.outlineOffset = "";
    el.style.boxShadow = "";
    el.style.display = "";
    el.style.overflow = "";
    el.style.maxHeight = "";
    el.style.transformOrigin = "";
    el.style.transform = "";
    el.style.opacity = "";
    el.style.backgroundColor = "";
    el.querySelectorAll(`[${OWN_ATTR}]:not([${REPORT_ATTR}])`).forEach((n) => n.remove());
    const prev = el.previousElementSibling;
    if (prev?.hasAttribute?.(OWN_ATTR)) prev.remove();
  }

  function cleanupOrphanBars() {
    document
      .querySelectorAll(`[${OWN_ATTR}]:not([${REPORT_ATTR}]):not(#xclean-toast):not(#xclean-hover-preview)`)
      .forEach((bar) => {
        if (bar.closest?.(X_SELECTOR)) return;
        // Only top-level bars can be orphans; buttons inside a bar also carry OWN_ATTR.
        if (bar.parentElement?.closest?.(`[${OWN_ATTR}]`)) return;
        const next = bar.nextElementSibling;
        if (!next || !next.matches?.(X_SELECTOR)) {
          bar.remove();
        }
      });
  }

  function scheduleOrphanCleanup() {
    if (orphanTimer) return;
    orphanTimer = setTimeout(() => {
      orphanTimer = null;
      checkRouteChange();
      cleanupOrphanBars();
    }, ORPHAN_DEBOUNCE_MS);
  }

  function checkRouteChange() {
    if (location.href === lastHref) return;
    lastHref = location.href;
    removedOnPage = 0;
    localSavedOnPage = 0;
    countedKeys.clear();
    silentHideTimestamps.length = 0;
    burstPauseUntil = 0;
    hasFlushedOnPage = false;
    paletteCache = null;
    hideHoverPreview();
    cleanupOrphanBars();
    chrome.runtime.sendMessage({ type: "resetBadge" }).catch(() => {});
  }

  function recordSilentHideAndCheckBurst() {
    const now = Date.now();
    while (silentHideTimestamps.length && now - silentHideTimestamps[0] > BURST_WINDOW_MS) {
      silentHideTimestamps.shift();
    }
    silentHideTimestamps.push(now);
    if (silentHideTimestamps.length >= BURST_LIMIT) {
      burstPauseUntil = now + BURST_COOLDOWN_MS;
      showToast("연속 대량 차단 감지 · X 요청 제한 방지를 위해 잠시 대기");
      return true;
    }
    return false;
  }

  function clearAllXCleanUi() {
    pending.clear();
    clearTimeout(timer);
    timer = null;
    mutationRoots.clear();
    hideHoverPreview();
    document.getElementById("xclean-hover-preview")?.remove();
    document.querySelectorAll(X_SELECTOR).forEach((el) => {
      clearXUi(el);
      removeReportButton(el);
    });
    document.querySelectorAll(`[${REPORT_ATTR}]`).forEach((n) => n.remove());
  }

  function animateHideX(el, bar, instant = false) {
    cancelHideAnimation(el);
    let cancelled = false;
    let failSafe = null;
    let pulse = null;
    let shrink = null;

    el._xcleanCancelHide = () => {
      cancelled = true;
      clearTimeout(failSafe);
      try {
        pulse?.cancel();
      } catch {
        // ignore
      }
      try {
        shrink?.cancel();
      } catch {
        // ignore
      }
    };

    const finish = () => {
      if (cancelled || !el.isConnected) return;
      clearTimeout(failSafe);
      el.style.display = "none";
      cancelHideAnimation(el);
      el.style.outline = "";
      el.style.outlineOffset = "";
      el.style.boxShadow = "";
      el.style.overflow = "";
      el.style.maxHeight = "";
      el.style.transformOrigin = "";
      el.style.transform = "";
      el.style.opacity = "";
      el.style.backgroundColor = "";
      if (bar && !bar.isConnected && el.parentElement) {
        el.parentElement.insertBefore(bar, el);
        if (!instant && typeof bar.animate === "function") {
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

    if (instant || document.hidden || typeof el.animate !== "function") {
      finish();
      return;
    }

    failSafe = setTimeout(finish, 1800);
    const startHeight = el.getBoundingClientRect().height || 180;
    el.style.outline = "2px solid #f4212e";
    el.style.outlineOffset = "-2px";
    el.style.transformOrigin = "center center";

    pulse = el.animate(
      [
        { boxShadow: "0 0 0 0 rgba(244,33,46,.6)", outlineColor: "#f4212e", backgroundColor: "rgba(244,33,46,.07)" },
        { boxShadow: "0 0 0 10px rgba(244,33,46,0)", outlineColor: "#ff6b78", backgroundColor: "rgba(244,33,46,.14)" },
      ],
      { duration: 360, iterations: 2, easing: "ease-out" },
    );

    pulse.finished
      .catch(() => {})
      .then(() => {
        if (cancelled || !el.isConnected) return;
        el.style.overflow = "hidden";
        shrink = el.animate(
          [
            { maxHeight: `${startHeight}px`, transform: "scale(1)", opacity: 1 },
            { maxHeight: `${startHeight}px`, transform: "scale(1.015)", opacity: 0.9, offset: 0.2 },
            { maxHeight: "0px", transform: "scale(0.94)", opacity: 0 },
          ],
          { duration: 320, easing: "cubic-bezier(.4,0,.2,1)", fill: "forwards" },
        );
        return shrink.finished.catch(() => {});
      })
      .then(() => {
        finish();
      });
  }

  function attachReportButton(el) {
    if (!settings.enabled || !el.isConnected || el.querySelector(`[${REPORT_ATTR}]`)) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute(OWN_ATTR, "");
    btn.setAttribute(REPORT_ATTR, "");
    btn.title = "광고/홍보 계정으로 신고 (XClean 학습 반영)";

    const icon = makeSvgIcon("flag", 13, "currentColor");
    const label = document.createElement("span");
    label.textContent = "광고";
    btn.append(icon, label);

    const actionBar = el.querySelector('[role="group"]:last-of-type') || el.querySelector('[role="group"]');
    if (actionBar) {
      Object.assign(btn.style, {
        display: "inline-flex",
        alignItems: "center",
        gap: "4px",
        flexShrink: "0",
        alignSelf: "center",
        marginLeft: "6px",
        padding: "3px 9px",
        borderRadius: "9999px",
        border: "1px solid transparent",
        background: "transparent",
        color: "#71767b",
        font: '600 11.5px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        cursor: "pointer",
        transition: "background-color 0.15s, color 0.15s, border-color 0.15s",
      });
      btn.addEventListener("mouseenter", () => {
        btn.style.background = "rgba(244, 33, 46, 0.12)";
        btn.style.borderColor = "rgba(244, 33, 46, 0.35)";
        btn.style.color = "#f4212e";
      });
      btn.addEventListener("mouseleave", () => {
        btn.style.background = "transparent";
        btn.style.borderColor = "transparent";
        btn.style.color = "#71767b";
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
        position: "absolute",
        top: "8px",
        right: "12px",
        zIndex: "2147483645",
        display: "inline-flex",
        alignItems: "center",
        gap: "4px",
        padding: "3px 9px",
        borderRadius: "9999px",
        border: "1px solid rgba(244, 33, 46, 0.35)",
        background: "rgba(22, 24, 28, 0.85)",
        color: "#f4212e",
        font: '600 11px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        cursor: "pointer",
        transition: "background-color 0.15s, color 0.15s",
      });
      btn.addEventListener("mouseenter", () => {
        btn.style.background = "#f4212e";
        btn.style.color = "#ffffff";
      });
      btn.addEventListener("mouseleave", () => {
        btn.style.background = "rgba(22, 24, 28, 0.85)";
        btn.style.color = "#f4212e";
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
    const forceHide = true;
    const reason = "신고 차단";
    if (handle) {
      xFlagged[handle] = { p, forceHide, reason };
      delete xIgnored[handle];
      saveLocalKeys({ xFlaggedAccounts: xFlagged, xIgnoredAccounts: xIgnored });
      document.querySelectorAll(X_SELECTOR).forEach((node) => {
        if (isInMainFeed(node) && extractXHandle(node) === handle) {
          judged.add(node);
          const nodeDesc = { author_handle: `@${handle}` };
          const key = getTweetKey(node, nodeDesc);
          if (key) revealedKeys.delete(key);
          setCachedVerdict(key, { action: "ad", p, reason, source: "local", handle });
          if (node === el) countOnce(key, { localSaved: false });
          else if (key) countedKeys.add(key);
          actX(node, p, nodeDesc, { forceHide, accountBlocked: true, reason, source: "local", instant: node !== el });
        }
      });
    } else {
      judged.add(el);
      const key = getTweetKey(el, desc);
      if (key) revealedKeys.delete(key);
      setCachedVerdict(key, { action: "ad", p, reason, source: "local", handle: "" });
      countOnce(key, { localSaved: false });
      actX(el, p, desc, { forceHide, accountBlocked: true, reason, source: "local" });
    }
    showToast(`${handle ? `@${handle}` : "트윗"} 차단 계정 등록 · 숨김 처리`);
  }

  function blockAccount(handle, p, el) {
    if (el) recordFeedback("ad", describeX(el));
    if (!handle) return;
    const reason = "계정 차단";
    xFlagged[handle] = { p, forceHide: true, reason };
    delete xIgnored[handle];
    saveLocalKeys({ xFlaggedAccounts: xFlagged, xIgnoredAccounts: xIgnored });
    document.querySelectorAll(X_SELECTOR).forEach((node) => {
      if (isInMainFeed(node) && extractXHandle(node) === handle) {
        judged.add(node);
        const nodeDesc = { author_handle: `@${handle}` };
        const key = getTweetKey(node, nodeDesc);
        if (key) revealedKeys.delete(key);
        setCachedVerdict(key, { action: "ad", p, reason, source: "local", handle });
        if (key) countedKeys.add(key);
        actX(node, p, nodeDesc, {
          forceHide: true,
          accountBlocked: true,
          reason,
          source: "local",
          instant: settings.mode !== "highlight" || node !== el,
        });
      }
    });
    showToast(`@${handle} 계정 차단 · 숨김 처리`);
  }

  function ignoreHandle(handle, elForFeedback) {
    if (elForFeedback) {
      recordFeedback("not_ad", describeX(elForFeedback));
    }
    if (handle) {
      xIgnored[handle] = true;
      delete xFlagged[handle];
      saveLocalKeys({ xFlaggedAccounts: xFlagged, xIgnoredAccounts: xIgnored });
      purgeCacheBy((entry) => entry.handle === handle);
      document.querySelectorAll(X_SELECTOR).forEach((node) => {
        if (isInMainFeed(node) && extractXHandle(node) === handle) {
          judged.add(node);
          clearXUi(node);
          removeReportButton(node);
        }
      });
      showToast(`@${handle} 화이트리스트 등록`);
    } else if (elForFeedback) {
      const key = getTweetKey(elForFeedback, describeX(elForFeedback));
      if (key && verdictCache.delete(key)) scheduleSessionSave();
      clearXUi(elForFeedback);
      attachReportButton(elForFeedback);
      showToast("정상 트윗으로 학습 반영");
    }
  }

  function buildBarContainer(styles) {
    const bar = document.createElement("div");
    bar.setAttribute(OWN_ATTR, "");
    Object.assign(bar.style, {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "10px",
      flexWrap: "wrap",
      borderRadius: "12px",
      font: '500 12px/1.35 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      ...styles,
    });
    return bar;
  }

  function makeReasonPill(text, tone, palette) {
    const pill = document.createElement("span");
    pill.textContent = text;
    let bg = palette.btnBg;
    let color = palette.muted;
    let border = palette.border;
    if (tone === "danger") {
      bg = "rgba(244, 33, 46, 0.14)";
      color = "#f4212e";
      border = "rgba(244, 33, 46, 0.3)";
    } else if (tone === "local") {
      bg = "rgba(29, 155, 240, 0.14)";
      color = "#1d9bf0";
      border = "rgba(29, 155, 240, 0.3)";
    }
    Object.assign(pill.style, {
      padding: "1px 7px",
      borderRadius: "9999px",
      background: bg,
      color,
      border: `1px solid ${border}`,
      fontSize: "10.5px",
      fontWeight: "600",
      whiteSpace: "nowrap",
    });
    return pill;
  }

  function markUncertainX(el, p, desc) {
    if (!el.isConnected) return false;
    const palette = getThemePalette();
    const handle = (desc?.author_handle || "").replace(/^@/, "").toLowerCase() || extractXHandle(el);
    clearXUi(el);
    const pct = `${(p * 100).toFixed(0)}%`;
    el.style.boxShadow = "inset 3px 0 0 #f59e0b";
    el.style.position ||= "relative";

    const bar = buildBarContainer({
      padding: "8px 14px",
      margin: "6px 16px 2px",
      background: palette.dark ? "rgba(245, 158, 11, 0.10)" : "rgba(245, 158, 11, 0.12)",
      border: "1px solid rgba(245, 158, 11, 0.35)",
      color: palette.text,
    });

    const left = document.createElement("span");
    Object.assign(left.style, { display: "inline-flex", alignItems: "center", gap: "7px", minWidth: "0", flexWrap: "wrap" });
    const icon = makeSvgIcon("alert", 14, "#f59e0b");
    const tag = document.createElement("strong");
    tag.textContent = "광고 애매함";
    tag.style.color = "#f59e0b";
    tag.style.fontWeight = "700";
    const meta = document.createElement("span");
    meta.textContent = `${handle ? `@${handle} · ` : ""}${pct} — 광고인가요?`;
    meta.style.color = palette.muted;
    left.append(icon, tag, meta);

    const right = document.createElement("span");
    Object.assign(right.style, { display: "inline-flex", alignItems: "center", gap: "6px" });
    right.appendChild(makeMiniBtn("광고 맞음", () => reportAdElement(el, Math.max(p, 0.9)), palette, "danger"));
    right.appendChild(makeMiniBtn("아님", () => ignoreHandle(handle, el), palette, "ok"));

    bar.append(left, right);
    el.parentElement?.insertBefore(bar, el);
    return true;
  }

  function actX(el, p, desc, opts = {}) {
    if (!el.isConnected) return false;
    const palette = getThemePalette();
    const {
      forceHide = false,
      accountBlocked = false,
      reason = "",
      source = "ai",
      instant = false,
      preview: providedPreview = null,
    } = opts;
    const handle = (desc?.author_handle || "").replace(/^@/, "").toLowerCase() || extractXHandle(el);
    clearXUi(el);
    const pct = `${(p * 100).toFixed(0)}%`;
    const who = handle ? `@${handle}` : "광고 의심";

    if (accountBlocked) {
      animateHideX(el, null, instant);
      console.debug("[xclean] blocked-account hidden", who);
      return true;
    }

    const shouldHide = forceHide || settings.mode !== "highlight";
    const reasonLabel = reason || `AI ${pct}`;

    if (shouldHide) {
      const preview = providedPreview || extractPreviewMeta(el, desc);
      const bar = buildBarContainer({
        padding: "9px 14px",
        margin: "6px 16px",
        background: palette.surface,
        border: `1px solid ${palette.border}`,
        color: palette.text,
        flexDirection: "column",
        alignItems: "stretch",
        gap: "7px",
      });

      const revealKey = getTweetKey(el, desc);
      const revealOriginal = () => {
        if (revealKey) revealedKeys.add(revealKey);
        judged.add(el);
        clearXUi(el);
        bar.remove();
      };

      const topRow = document.createElement("div");
      Object.assign(topRow.style, {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "10px",
        flexWrap: "wrap",
      });

      const left = document.createElement("span");
      Object.assign(left.style, { display: "inline-flex", alignItems: "center", gap: "7px", minWidth: "0", flexWrap: "wrap" });
      const iconColor = accountBlocked ? "#f4212e" : source === "local" ? "#1d9bf0" : palette.muted;
      const icon = makeSvgIcon("shield", 14, iconColor);
      const brand = document.createElement("span");
      brand.textContent = "XClean";
      brand.style.color = palette.muted;
      brand.style.fontWeight = "600";
      const sep1 = document.createElement("span");
      sep1.textContent = "·";
      sep1.style.color = palette.muted;
      left.append(icon, brand, sep1);

      if (preview.avatar) {
        const av = document.createElement("img");
        av.src = preview.avatar;
        av.alt = "";
        Object.assign(av.style, {
          width: "16px",
          height: "16px",
          borderRadius: "50%",
          objectFit: "cover",
          flexShrink: "0",
        });
        av.addEventListener("error", () => av.remove());
        left.appendChild(av);
      }

      const target = document.createElement("strong");
      target.textContent = who;
      target.style.color = palette.text;
      target.style.fontWeight = "600";
      const reasonTone = accountBlocked ? "danger" : source === "local" ? "local" : "neutral";
      const pill = makeReasonPill(reasonLabel, reasonTone, palette);
      left.append(target, pill);

      const right = document.createElement("span");
      Object.assign(right.style, { display: "inline-flex", alignItems: "center", gap: "6px" });
      right.appendChild(makeMiniBtn("보기", revealOriginal, palette));
      if (handle && !accountBlocked) {
        right.appendChild(makeMiniBtn("계정 차단", () => blockAccount(handle, p, el), palette, "danger"));
      }
      right.appendChild(makeMiniBtn("광고 아님", () => ignoreHandle(handle, el), palette, "ok"));

      topRow.append(left, right);
      bar.appendChild(topRow);

      if (settings.showPreview !== false && (preview.images.length > 0 || preview.text)) {
        const previewStrip = document.createElement("div");
        previewStrip.title = "클릭하면 원본 글 펼치기";
        Object.assign(previewStrip.style, {
          display: "flex",
          alignItems: "center",
          gap: "9px",
          padding: "6px 8px",
          borderRadius: "8px",
          background: palette.dark ? "rgba(0, 0, 0, 0.38)" : "rgba(15, 20, 25, 0.04)",
          border: `1px solid ${palette.border}`,
          cursor: "pointer",
        });
        previewStrip.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          revealOriginal();
        });

        if (preview.images.length > 0) {
          const thumbs = document.createElement("span");
          Object.assign(thumbs.style, { display: "inline-flex", alignItems: "center", gap: "5px", flexShrink: "0" });
          const shownImages = preview.images.slice(0, 2);
          for (const src of shownImages) {
            const thumb = document.createElement("img");
            thumb.setAttribute("data-xclean-preview-img", "");
            thumb.src = src;
            thumb.alt = "";
            thumb.loading = "lazy";
            Object.assign(thumb.style, {
              width: "42px",
              height: "42px",
              borderRadius: "7px",
              objectFit: "cover",
              border: `1px solid ${palette.border}`,
              flexShrink: "0",
              opacity: "0.9",
              transition: "opacity 0.15s, transform 0.15s",
            });
            thumb.addEventListener("mouseenter", () => {
              thumb.style.opacity = "1";
              thumb.style.transform = "scale(1.04)";
              showHoverPreview(src, thumb);
            });
            thumb.addEventListener("mouseleave", () => {
              thumb.style.opacity = "0.9";
              thumb.style.transform = "scale(1)";
              hideHoverPreview();
            });
            thumb.addEventListener("error", () => thumb.remove());
            thumbs.appendChild(thumb);
          }
          if (preview.images.length > 2) {
            const more = document.createElement("span");
            more.textContent = `+${preview.images.length - 2}`;
            Object.assign(more.style, {
              padding: "2px 6px",
              borderRadius: "9999px",
              background: palette.btnBg,
              border: `1px solid ${palette.border}`,
              color: palette.muted,
              fontSize: "10.5px",
              fontWeight: "600",
            });
            thumbs.appendChild(more);
          }
          previewStrip.appendChild(thumbs);
        }

        const excerpt = document.createElement("span");
        excerpt.textContent = preview.text || `이미지 ${preview.images.length}장`;
        Object.assign(excerpt.style, {
          display: "-webkit-box",
          WebkitLineClamp: "2",
          WebkitBoxOrient: "vertical",
          overflow: "hidden",
          fontSize: "11.5px",
          lineHeight: "1.35",
          color: palette.muted,
          minWidth: "0",
          flex: "1",
        });
        previewStrip.appendChild(excerpt);
        bar.appendChild(previewStrip);
      }

      animateHideX(el, bar, instant);
    } else {
      el.style.outline = "2px solid rgba(244, 33, 46, 0.65)";
      el.style.outlineOffset = "-2px";
      el.style.position ||= "relative";

      const bar = buildBarContainer({
        padding: "8px 14px",
        margin: "6px 16px 2px",
        background: palette.dark ? "rgba(244, 33, 46, 0.10)" : "rgba(244, 33, 46, 0.08)",
        border: "1px solid rgba(244, 33, 46, 0.45)",
        color: palette.text,
      });

      const left = document.createElement("span");
      Object.assign(left.style, { display: "inline-flex", alignItems: "center", gap: "7px", minWidth: "0", flexWrap: "wrap" });
      const icon = makeSvgIcon("shield", 14, "#f4212e");
      const badge = document.createElement("span");
      badge.textContent = accountBlocked ? "광고 계정" : reasonLabel;
      Object.assign(badge.style, {
        padding: "2px 8px",
        borderRadius: "9999px",
        background: "#f4212e",
        color: "#ffffff",
        fontSize: "11px",
        fontWeight: "700",
      });
      const target = document.createElement("span");
      target.textContent = who;
      target.style.color = palette.text;
      target.style.fontWeight = "600";
      left.append(icon, badge, target);

      const right = document.createElement("span");
      Object.assign(right.style, { display: "inline-flex", alignItems: "center", gap: "6px" });
      if (handle) {
        right.appendChild(makeMiniBtn("계정 숨기기", () => blockAccount(handle, p, el), palette, "danger"));
      }
      right.appendChild(makeMiniBtn("광고 아님", () => ignoreHandle(handle, el), palette, "ok"));

      bar.append(left, right);
      el.parentElement?.insertBefore(bar, el);
    }
    console.debug("[xclean] ad", p.toFixed(2), reasonLabel, desc);
    return true;
  }

  // ---------- scanning & batching ----------

  function collectCandidates(root) {
    if (!settings.enabled) return [];
    const scope = root.nodeType === Node.ELEMENT_NODE ? root : document.body;
    if (!scope) return [];
    const found = new Set();
    if (scope.matches?.(X_SELECTOR)) found.add(scope);
    const closest = scope.closest?.(X_SELECTOR);
    if (closest) found.add(closest);
    scope.querySelectorAll(X_SELECTOR).forEach((el) => found.add(el));

    const toJudge = [];
    for (const el of found) {
      if (!isInMainFeed(el)) continue;
      const handle = extractXHandle(el);
      if (handle && xIgnored[handle]) {
        judged.add(el);
        clearXUi(el);
        removeReportButton(el);
        continue;
      }
      if (!acceptable(el)) continue;

      if (handle && xFlagged[handle]) {
        if (Date.now() < burstPauseUntil) {
          continue;
        }
        judged.add(el);
        const info = xFlagged[handle];
        const desc = { author_handle: `@${handle}` };
        const key = getTweetKey(el, desc);
        if (key && revealedKeys.has(key)) continue;
        countOnce(key, { localSaved: true });
        actX(el, info.p ?? 1.0, desc, {
          forceHide: true,
          accountBlocked: true,
          source: "local",
          instant: true,
        });
        recordSilentHideAndCheckBurst();
        continue;
      }

      const desc = describeX(el);
      descCache.set(el, desc);
      if (isVisible(el)) attachReportButton(el);
      const key = getTweetKey(el, desc);
      if (key && revealedKeys.has(key)) {
        judged.add(el);
        continue;
      }
      if (key && verdictCache.has(key)) {
        judged.add(el);
        const cached = verdictCache.get(key);
        verdictCache.delete(key);
        verdictCache.set(key, cached);
        if (cached.fromSession) {
          // First hit after a reload: count it for this page's badge (the API call was saved).
          delete cached.fromSession;
          if (cached.action === "ad") countOnce(key, { localSaved: true });
        }
        if (cached.action === "ad") {
          actX(el, cached.p, desc, {
            reason: cached.reason,
            source: cached.source,
            instant: true,
            preview: cached.preview,
          });
        } else if (cached.action === "uncertain") {
          markUncertainX(el, cached.p, desc);
        }
        continue;
      }

      const localHit = checkLocalFilter(desc);
      if (localHit) {
        judged.add(el);
        const preview = extractPreviewMeta(el, desc);
        setCachedVerdict(key, {
          action: "ad",
          p: localHit.p,
          reason: localHit.reason,
          source: "local",
          handle,
          preview,
        });
        const isNew = countOnce(key, { localSaved: true });
        actX(el, localHit.p, desc, {
          reason: localHit.reason,
          source: "local",
          instant: !isNew,
          preview,
        });
        continue;
      }

      // AI calls only for tweets near the viewport. Far ones stay un-judged and are
      // picked up by a later scroll/mutation scan once they come close.
      if (!isNearViewport(el)) continue;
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
    hasFlushedOnPage = true;
    try {
      els.forEach((el) => judged.add(el));
      const candidates = els.map((el) => descCache.get(el) || describeX(el));
      els.forEach((el) => descCache.delete(el));
      const page = { host: location.hostname, title: (document.title || "").slice(0, 120) };
      const res = await chrome.runtime.sendMessage({ type: "judge", page, candidates });
      if (!settings.enabled) return;
      if (!res || res.error) {
        lastError = res?.error ?? "No response from the service worker";
        console.warn("[xclean]", lastError);
        return;
      }
      lastError = null;
      let newHits = 0;
      const uncertainFloor = Math.max(0.45, settings.threshold - 0.2);
      res.probabilities.forEach((p, i) => {
        const el = els[i];
        const desc = candidates[i];
        const handle = (desc?.author_handle || "").replace(/^@/, "").toLowerCase() || extractXHandle(el);
        if (handle && xIgnored[handle]) return;
        const key = getTweetKey(el, desc);

        if (p >= settings.threshold) {
          const reason = `AI ${(p * 100).toFixed(0)}%`;
          const preview = extractPreviewMeta(el, desc);
          setCachedVerdict(key, { action: "ad", p, reason, source: "ai", handle, preview });
          if (actX(el, p, desc, { reason, source: "ai", preview })) {
            if (!key || !countedKeys.has(key)) {
              if (key) countedKeys.add(key);
              newHits += 1;
            }
          }
        } else if (p >= uncertainFloor) {
          setCachedVerdict(key, { action: "uncertain", p, source: "ai", handle });
          markUncertainX(el, p, desc);
        } else {
          setCachedVerdict(key, { action: "ok", p, source: "ai", handle });
        }
      });
      if (newHits > 0) {
        removedOnPage += newHits;
        chrome.runtime.sendMessage({ type: "blocked", count: newHits, localSaved: 0 }).catch(() => {});
        showToast(`XClean · 광고 ${newHits}건 ${settings.mode === "highlight" ? "표시" : "숨김"} (${res.latencyMs}ms)`);
      }
    } catch (err) {
      lastError = err?.message ?? String(err);
      console.warn("[xclean]", err);
    } finally {
      busy = false;
      if (pending.size && settings.enabled) schedule();
    }
  }

  function schedule() {
    clearTimeout(timer);
    // First batch on a page (or a big backlog) goes out fast; later trickles are coalesced.
    const delay = !hasFlushedOnPage || pending.size >= 8 ? FAST_DEBOUNCE_MS : DEBOUNCE_MS;
    timer = setTimeout(flush, delay);
  }

  function scan(root = document.body) {
    if (!root || !settings.enabled) return;
    checkRouteChange();
    for (const el of collectCandidates(root)) pending.add(el);
    if (pending.size) schedule();
  }

  // ---------- wiring ----------

  function hasQueuedAncestor(node) {
    for (let p = node.parentElement; p; p = p.parentElement) if (mutationRoots.has(p)) return true;
    return false;
  }

  function flushMutationRoots() {
    mutationTimer = null;
    if (!settings.enabled) {
      mutationRoots.clear();
      return;
    }
    checkRouteChange();
    const roots = [...mutationRoots].filter((n) => n.isConnected && !hasQueuedAncestor(n));
    mutationRoots.clear();
    for (const n of roots) scan(n);
  }

  // X mutates the DOM constantly (counters, video scrubbers, tooltips), so added roots are
  // coalesced and scanned at most once per MUTATION_DEBOUNCE_MS instead of per mutation.
  const observer = new MutationObserver((mutations) => {
    if (!settings.enabled) return;
    let sawRemoval = false;
    for (const m of mutations) {
      if (m.type === "childList") {
        if (m.removedNodes.length) sawRemoval = true;
        for (const n of m.addedNodes) if (n.nodeType === Node.ELEMENT_NODE && !isOurs(n)) mutationRoots.add(n);
      }
    }
    if (mutationRoots.size && !mutationTimer) mutationTimer = setTimeout(flushMutationRoots, MUTATION_DEBOUNCE_MS);
    if (sawRemoval) scheduleOrphanCleanup();
  });

  function start() {
    if (settings.enabled) scan(document.body);
    observer.observe(document.documentElement, { childList: true, subtree: true });
    let scrollT = null;
    addEventListener(
      "scroll",
      () => {
        hideHoverPreview();
        if (!settings.enabled) return;
        clearTimeout(scrollT);
        scrollT = setTimeout(() => scan(document.body), 400);
      },
      { passive: true },
    );
    addEventListener("popstate", () => {
      checkRouteChange();
      if (settings.enabled) scan(document.body);
    });
  }

  Promise.all([chrome.storage.sync.get(DEFAULTS), loadXState(), readSessionVerdicts()]).then(([s, , sessionEntries]) => {
    Object.assign(settings, s);
    hydrateSessionVerdicts(sessionEntries);
    if (document.readyState === "loading") addEventListener("DOMContentLoaded", start, { once: true });
    else start();
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "sync") {
      for (const [k, { newValue }] of Object.entries(changes)) if (k in DEFAULTS) settings[k] = newValue;
      if (changes.enabled?.newValue === false) {
        clearAllXCleanUi();
        return;
      }
      if (changes.enabled?.newValue === true) {
        judged = new WeakSet();
        scan(document.body);
        return;
      }
      const needsRescan =
        Boolean(changes.apiKey?.newValue) ||
        Boolean(changes.localFastFilter) ||
        Boolean(changes.blockAffiliateDomains) ||
        Boolean(changes.mode) ||
        Boolean(changes.threshold) ||
        Boolean(changes.showPreview);
      if (needsRescan) {
        if (changes.localFastFilter || changes.blockAffiliateDomains) {
          purgeCacheBy((entry) => entry.source === "local");
        }
        if (changes.threshold) {
          purgeCacheBy((entry) => entry.source === "ai");
        }
        judged = new WeakSet();
        document.querySelectorAll(X_SELECTOR).forEach(clearXUi);
        if (settings.enabled) scan(document.body);
      }
    } else if (areaName === "local") {
      let rulesChanged = false;
      if (changes.xFlaggedAccounts) {
        const next = changes.xFlaggedAccounts.newValue || {};
        if (JSON.stringify(next) !== JSON.stringify(xFlagged)) {
          xFlagged = next;
          rulesChanged = true;
        }
      }
      if (changes.xIgnoredAccounts) {
        const next = changes.xIgnoredAccounts.newValue || {};
        if (JSON.stringify(next) !== JSON.stringify(xIgnored)) {
          xIgnored = next;
          rulesChanged = true;
        }
      }
      if (changes.xCustomKeywords) {
        const next = Array.isArray(changes.xCustomKeywords.newValue) ? changes.xCustomKeywords.newValue : [];
        if (JSON.stringify(next) !== JSON.stringify(xCustomKeywords)) {
          xCustomKeywords = next;
          rulesChanged = true;
        }
      }
      if (changes.xFeedbackExamples) {
        xFeedback = Array.isArray(changes.xFeedbackExamples.newValue) ? changes.xFeedbackExamples.newValue : [];
      }
      if (rulesChanged) {
        purgeCacheBy(
          (entry) =>
            entry.source === "local" ||
            Boolean(entry.handle && (xIgnored[entry.handle] || xFlagged[entry.handle])),
        );
        judged = new WeakSet();
        clearAllXCleanUi();
        if (settings.enabled) scan(document.body);
      }
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "getStats") {
      sendResponse({
        removedOnPage,
        localSavedOnPage,
        pending: pending.size,
        lastError,
        profileHandle: getCurrentProfileHandle(),
      });
    } else if (msg?.type === "rescan") {
      verdictCache.clear();
      clearSessionVerdicts();
      revealedKeys.clear();
      judged = new WeakSet();
      descCache = new WeakMap();
      hasFlushedOnPage = false;
      clearAllXCleanUi();
      if (settings.enabled) scan(document.body);
      sendResponse({ ok: true, pending: pending.size });
    }
    return false;
  });
})();
