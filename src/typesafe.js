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

const X_AD_CRITERIA = {
  true:
    "An advertisement, promoted tweet, or commercial/promotional/spam account on X (Twitter): " +
    "posts marked Ad / Promoted / 광고 / 프로모션; affiliate or referral link spam (e.g. Coupang Partners coupa.ng, AliExpress, Amazon affiliate, discount codes); " +
    "crypto/stock/forex/gambling/betting/adult/Telegram/KakaoTalk open-chat solicitation; " +
    "brand/store/service marketing accounts pushing products, apps, courses, or paid promotions; " +
    "or spam/bot replies steering users to external commercial links.",
  false:
    "Organic, non-promotional X (Twitter) content: personal thoughts, daily life, news reporting, memes, fan art, " +
    "tech/coding/design discussions, honest reviews without affiliate/commercial solicitation, or normal replies and conversations.",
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
    ? " Pay close attention to `user_feedback_examples`: items with verdict=\"ad\" are accounts/posts this user explicitly reported as ads (even if subtle), and verdict=\"not_ad\" are false positives to avoid flagging."
    : "";
  const questions = {};
  candidates.forEach((_, i) => {
    questions[`ad_${i}`] = {
      type: "noul",
      instructions:
        `Is the X (Twitter) post or account in \`candidates[${i}]\` an advertisement, promoted post, affiliate/referral spam, or a commercial promotional account? ` +
        "Judge it by its author name, handle, tweet/bio text, promoted label, links, and card content." +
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

async function postWithRetry({ url, apiKey, payload, fetchImpl, attempts = 4 }) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt++) {
    let res;
    try {
      res = await fetchImpl(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
    } catch (err) {
      lastError = err;
      await sleep(backoffMs(attempt));
      continue;
    }
    if (res.ok) return res.json();

    const text = await res.text().catch(() => "");
    lastError = new Error(`TypeSafe API ${res.status}: ${text.slice(0, 300)}`);
    if (!RETRYABLE.has(res.status)) throw lastError;

    const retryAfter = Number(res.headers.get("retry-after"));
    await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoffMs(attempt));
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
  const res = await fetchImpl(resolveModelsUrl(baseUrl), {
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
