// XClean — AI Ad & Promotional Account Filter for X (x.com / twitter.com).
// Note: X enforces Trusted Types CSP, so never use innerHTML/outerHTML here.
(() => {
  if (window.__xcleanLoaded) return;
  window.__xcleanLoaded = true;

  const DEFAULTS = { apiKey: "", enabled: true, threshold: 0.7, mode: "remove", toast: true };
  const MAX_PER_BATCH = 30;
  const DEBOUNCE_MS = 600;
  const MAX_FEEDBACK = 12;
  const OWN_ATTR = "data-xclean";
  const REPORT_ATTR = "data-xclean-report";
  const X_SELECTOR = 'article[data-testid="tweet"], [data-testid="UserCell"]';
  const X_PROMO_RE = /^(ad|promoted|광고|프로모션|sponsored)$/i;
  const SVG_NS = "http://www.w3.org/2000/svg";

  const settings = { ...DEFAULTS };
  let xFlagged = {}; // handle (lowercase, no @) -> { p, forceHide }
  let xIgnored = {}; // handle (lowercase, no @) -> true
  let xFeedback = []; // [{ verdict: "ad"|"not_ad", author_handle, author_name, text, card_text, external_links }]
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
    xFeedback = xFeedback.filter(
      (f) => !(f.author_handle && f.author_handle === entry.author_handle && f.text === entry.text),
    );
    xFeedback.push(entry);
    if (xFeedback.length > MAX_FEEDBACK) xFeedback = xFeedback.slice(-MAX_FEEDBACK);
    saveXState();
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

  function clearXUi(el) {
    el.style.outline = "";
    el.style.outlineOffset = "";
    el.style.boxShadow = "";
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
      el.style.boxShadow = "";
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
    el.style.outline = "2px solid #f4212e";
    el.style.outlineOffset = "-2px";
    el.style.transformOrigin = "center center";

    const pulse = el.animate(
      [
        { boxShadow: "0 0 0 0 rgba(244,33,46,.6)", outlineColor: "#f4212e", backgroundColor: "rgba(244,33,46,.07)" },
        { boxShadow: "0 0 0 10px rgba(244,33,46,0)", outlineColor: "#ff6b78", backgroundColor: "rgba(244,33,46,.14)" },
      ],
      { duration: 360, iterations: 2, easing: "ease-out" },
    );

    pulse.finished
      .catch(() => {})
      .then(() => {
        if (!el.isConnected) return;
        el.style.overflow = "hidden";
        const shrink = el.animate(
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
    showToast(`${handle ? `@${handle}` : "트윗"} 광고 등록 · 학습 반영`);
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
    showToast(`@${handle} 계정 차단 · 학습 반영`);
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
      showToast(`@${handle} 정상 계정으로 저장`);
    } else if (elForFeedback) {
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
    Object.assign(left.style, { display: "inline-flex", alignItems: "center", gap: "7px", minWidth: "0" });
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
    const { forceHide = false, accountBlocked = false } = opts;
    const handle = (desc?.author_handle || "").replace(/^@/, "").toLowerCase() || extractXHandle(el);
    clearXUi(el);
    const pct = `${(p * 100).toFixed(0)}%`;
    const who = handle ? `@${handle}` : "광고 의심";
    const shouldHide = forceHide || settings.mode !== "highlight";

    if (shouldHide) {
      const bar = buildBarContainer({
        padding: "9px 14px",
        margin: "6px 16px",
        background: palette.surface,
        border: `1px solid ${palette.border}`,
        color: palette.text,
      });

      const left = document.createElement("span");
      Object.assign(left.style, { display: "inline-flex", alignItems: "center", gap: "7px", minWidth: "0" });
      const icon = makeSvgIcon("shield", 14, accountBlocked ? "#f4212e" : palette.muted);
      const brand = document.createElement("span");
      brand.textContent = accountBlocked ? "XClean 차단" : "XClean";
      brand.style.color = accountBlocked ? "#f4212e" : palette.muted;
      brand.style.fontWeight = "600";
      const sep1 = document.createElement("span");
      sep1.textContent = "·";
      sep1.style.color = palette.muted;
      const target = document.createElement("strong");
      target.textContent = who;
      target.style.color = palette.text;
      target.style.fontWeight = "600";
      left.append(icon, brand, sep1, target);
      if (!accountBlocked) {
        const score = document.createElement("span");
        score.textContent = `· ${pct}`;
        score.style.color = palette.muted;
        left.appendChild(score);
      }

      const right = document.createElement("span");
      Object.assign(right.style, { display: "inline-flex", alignItems: "center", gap: "6px" });
      right.appendChild(
        makeMiniBtn("보기", () => {
          el.style.display = "";
          bar.remove();
        }, palette),
      );
      if (handle && !accountBlocked) {
        right.appendChild(makeMiniBtn("계정 차단", () => blockAccount(handle, p, el), palette, "danger"));
      }
      right.appendChild(makeMiniBtn("광고 아님", () => ignoreHandle(handle, el), palette, "ok"));

      bar.append(left, right);
      animateHideX(el, bar);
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
      Object.assign(left.style, { display: "inline-flex", alignItems: "center", gap: "7px", minWidth: "0" });
      const icon = makeSvgIcon("shield", 14, "#f4212e");
      const badge = document.createElement("span");
      badge.textContent = accountBlocked ? "광고 계정" : `광고 의심 ${pct}`;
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
    console.debug("[xclean] ad", p.toFixed(2), desc);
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
        console.warn("[xclean]", lastError);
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
        showToast(`XClean · 광고 ${hits}건 ${settings.mode === "highlight" ? "표시" : "숨김"} (${res.latencyMs}ms)`);
      }
    } catch (err) {
      lastError = err?.message ?? String(err);
      console.warn("[xclean]", err);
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
