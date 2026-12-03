// Shared TypeSafe (System One / Jev) integration with LLM Gateway support.
// Used by the extension service worker and by test/live-check.mjs in Node.
// Docs: https://docs.typesafe.ai/api  (POST /v1/systemone, Noul questions)

export const GATEWAY_PRESETS = {
  llmgateway: {
    label: "LLM Gateway (llmgateway.io)",
    baseUrl: "https://api.llmgateway.io",
    model: "jev-latest",
  },
  vercel: {
    label: "Vercel AI Gateway",
    baseUrl: "https://ai-gateway.vercel.sh/typesafe",
    model: "jev-latest",
  },
  pydantic: {
    label: "Pydantic AI Gateway",
    baseUrl: "https://gateway-us.pydantic.dev/proxy/typesafe",
    model: "jev-latest",
  },
  typesafe: {
    label: "TypeSafe Direct",
    baseUrl: "https://api.typesafe.ai",
    model: "jev-latest",
  },
  custom: {
    label: "Custom Gateway",
    baseUrl: "",
    model: "jev-latest",
  },
};

export const DEFAULT_BASE_URL = GATEWAY_PRESETS.llmgateway.baseUrl;
export const TYPESAFE_ENDPOINT = "https://api.typesafe.ai/v1/systemone";
export const TYPESAFE_MODELS_ENDPOINT = "https://api.typesafe.ai/v1/models";
export const DEFAULT_MODEL = "jev-latest";

/** Normalize a gateway base URL so users can paste bare host, /v1, or /v1/systemone. */
export function normalizeBaseUrl(baseUrl) {
  const raw = (baseUrl || DEFAULT_BASE_URL).trim().replace(/\/+$/, "");
  return raw.replace(/\/v1\/systemone$/i, "").replace(/\/v1$/i, "");
}

export function resolveSystemOneUrl(baseUrl) {
  return `${normalizeBaseUrl(baseUrl)}/v1/systemone`;
}

export function resolveModelsUrl(baseUrl) {
  return `${normalizeBaseUrl(baseUrl)}/v1/models`;
}

// Jev context limits (docs/model-jaggedness): 64k tokens for state + all
// questions, 32k for state + longest question. ~30 compact candidates stay
// far below that; the content script also batches with this cap.
export const MAX_CANDIDATES_PER_REQUEST = 30;

// Criteria and instructions repeat once per candidate (up to 30x per batch),
// so they are kept terse to cut payload bytes and prompt tokens.
const X_AD_CRITERIA = {
  true:
    "X ad/promo: Ad/Promoted/광고/프로모션 label; affiliate/referral/coupon links (coupa.ng, AliExpress, Amazon); " +
    "crypto/stock/forex/gambling/adult/Telegram/Kakao solicitation; brands/stores pushing products, apps, courses; " +
    "spam replies with commercial links.",
  false: "Organic: personal life, news, memes, fan art, tech talk, honest non-affiliate reviews, replies.",
};

/**
 * Build the System One request for a batch of X (Twitter) candidates.
 * Every candidate gets its own Noul question over the same state, so the
 * whole batch is one API call (speculative fan-out pattern).
 */
export function buildRequest({ page, candidates, feedback = [], model = DEFAULT_MODEL }) {
  if (!Array.isArray(candidates) || candidates.length === 0) {
    throw new Error("buildRequest: candidates must be a non-empty array");
  }
  if (candidates.length > MAX_CANDIDATES_PER_REQUEST) {
    throw new Error(`buildRequest: at most ${MAX_CANDIDATES_PER_REQUEST} candidates per request`);
  }
  const hasFeedback = Array.isArray(feedback) && feedback.length > 0;
  const feedbackHint = hasFeedback
    ? " Heed user_feedback_examples: ad=user-reported ads (even subtle); not_ad=false positives."
    : "";
  const questions = {};
  candidates.forEach((_, i) => {
    questions[`ad_${i}`] = {
      type: "noul",
      instructions:
        `Is candidates[${i}] an ad, promo, affiliate spam, or commercial account? ` +
        "Check name, handle, text, label, links, card." +
        feedbackHint,
      criteria: X_AD_CRITERIA,
    };
  });
  const state = hasFeedback ? { page, user_feedback_examples: feedback, candidates } : { page, candidates };
  return { model, state, questions };
}

/** Extract the per-candidate "is an ad" probabilities from a response body. */
export function parseResponse(body, count) {
  const probabilities = [];
  for (let i = 0; i < count; i++) {
    const answer = body?.answers?.[`ad_${i}`];
    if (!answer || answer.type !== "noul" || typeof answer.noul !== "number") {
      throw new Error(`parseResponse: missing noul answer for candidate ${i}`);
    }
    probabilities.push(answer.noul);
  }
  return { model: body.model, probabilities, usage: body.usage };
}

const RETRYABLE = new Set([429, 529, 500, 502, 503, 504]);
export const FETCH_TIMEOUT_MS = 15000;
const MAX_TIMEOUT_ATTEMPTS = 2;

function isTimeoutError(err) {
  return err?.name === "TimeoutError" || err?.name === "AbortError";
}

function timeoutMessage(timeoutMs) {
  return `Gateway request timed out after ${timeoutMs / 1000}s`;
}

/** fetch() that aborts after timeoutMs so a stalled gateway can never hang a batch forever. */
export async function fetchWithTimeout(fetchImpl, url, init = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  let fallbackTimer = null;
  let signal;
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    signal = AbortSignal.timeout(timeoutMs);
  } else {
    const controller = new AbortController();
    fallbackTimer = setTimeout(() => controller.abort(), timeoutMs);
    signal = controller.signal;
  }
  try {
    return await fetchImpl(url, { ...init, signal });
  } catch (err) {
    if (isTimeoutError(err)) {
      const timeoutErr = new Error(timeoutMessage(timeoutMs));
      timeoutErr.name = "TimeoutError";
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(fallbackTimer);
  }
}

async function postWithRetry({ url, apiKey, payload, fetchImpl, attempts = 4, timeoutMs = FETCH_TIMEOUT_MS }) {
  let lastError;
  let timeouts = 0;
  for (let attempt = 0; attempt < attempts; attempt++) {
    let res;
    try {
      res = await fetchWithTimeout(
        fetchImpl,
        url,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        },
        timeoutMs,
      );
      if (res.ok) return await res.json();
    } catch (err) {
      if (isTimeoutError(err)) {
        lastError = new Error(timeoutMessage(timeoutMs));
        // A stalled gateway gets one retry at most, then the batch fails cleanly.
        if (++timeouts >= MAX_TIMEOUT_ATTEMPTS) break;
      } else {
        lastError = err;
      }
      if (attempt < attempts - 1) await sleep(backoffMs(attempt));
      continue;
    }

    const text = await res.text().catch(() => "");
    lastError = new Error(`TypeSafe API ${res.status}: ${text.slice(0, 300)}`);
    if (!RETRYABLE.has(res.status)) throw lastError;

    if (attempt < attempts - 1) {
      const retryAfter = Number(res.headers.get("retry-after"));
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoffMs(attempt));
    }
  }
  throw lastError;
}

function backoffMs(attempt) {
  return 500 * 2 ** attempt + Math.random() * 250;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Judge a batch of candidates. Returns { model, probabilities, usage }.
 * probabilities[i] is P(candidates[i] is an ad) in [0, 1].
 */
export async function judgeCandidates({
  apiKey,
  baseUrl = DEFAULT_BASE_URL,
  page,
  candidates,
  feedback = [],
  model = DEFAULT_MODEL,
  fetchImpl = globalThis.fetch,
}) {
  if (!apiKey) throw new Error("No API key set.");
  const url = resolveSystemOneUrl(baseUrl);
  const payload = buildRequest({ page, candidates, feedback, model: model || DEFAULT_MODEL });
  const body = await postWithRetry({ url, apiKey, payload, fetchImpl });
  return parseResponse(body, candidates.length);
}

/** GET /v1/models – handles both TypeSafe ({ models }) and OpenAI-style ({ data }) gateways. */
export async function listModels({ apiKey, baseUrl = DEFAULT_BASE_URL, fetchImpl = globalThis.fetch }) {
  if (!apiKey) throw new Error("No API key set.");
  const res = await fetchWithTimeout(fetchImpl, resolveModelsUrl(baseUrl), {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (!res.ok) throw new Error(`Gateway API ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const body = await res.json();
  const items = body.models ?? body.data ?? [];
  return items.map((m) => ({ name: m.name ?? m.id }));
}

/**
 * Lightweight POST /v1/systemone probe used by the popup's "Test" button.
 * Verifies the gateway URL, API key auth, and selected Jev model end-to-end.
 */
export async function testConnection({
  apiKey,
  baseUrl = DEFAULT_BASE_URL,
  model = DEFAULT_MODEL,
  fetchImpl = globalThis.fetch,
}) {
  if (!apiKey) throw new Error("No API key set.");
  const url = resolveSystemOneUrl(baseUrl);
  const payload = {
    model: model || DEFAULT_MODEL,
    state: { ping: "connection test" },
    questions: {
      ping: {
        type: "noul",
        instructions: "Is this a paid advertisement?",
      },
    },
  };
  const body = await postWithRetry({ url, apiKey, payload, fetchImpl, attempts: 1 });
  const answer = body?.answers?.ping;
  if (!answer || answer.type !== "noul" || typeof answer.noul !== "number") {
    throw new Error("Unexpected response from gateway (missing noul answer).");
  }
  return { model: body.model ?? (model || DEFAULT_MODEL), ok: true };
}
