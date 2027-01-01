// Calls the configured language model and returns its answer as a parsed JSON object.
// Providers: "anthropic" (Messages API over Node's global fetch) and "mock" (development only).
// Client-facing errors are fixed messages; provider error bodies and keys are never
// returned or logged. Logs contain only provider, model, status code and latency.
const env = require("../config/env");
const httpError = require("../utils/httpError");

const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";

const NOT_CONFIGURED = "AI assistant is not configured";
const UNAVAILABLE = "AI service unavailable, please try again";
const UNUSABLE = "AI returned an unusable draft, please try again";

// Fixed answer for LLM_PROVIDER=mock, so the UI can be tested without network calls or cost.
const MOCK_DRAFT = {
  title: "Community Meetup",
  description:
    "Join us for a friendly community meetup to connect with fellow students and members.\n\n" +
    "What to expect\n- Introductions and open conversation\n- Time to share ideas",
  category: "Meetup",
  tags: ["community", "networking"],
  // The mock ignores the notes, so it never claims a place or date.
  venue: null,
  address: null,
  city: null,
  startsAt: null,
  endsAt: null,
  missingInfo: ["date", "time", "venue"],
};

function logCall(status, startedAt) {
  console.info(
    `[ai] provider=${env.LLM_PROVIDER} model=${env.LLM_MODEL || "-"} status=${status} latencyMs=${Date.now() - startedAt}`
  );
}

// Removes a surrounding ```json ... ``` fence, if any, then parses.
function parseJson(text) {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  try {
    return JSON.parse(fenced ? fenced[1] : trimmed);
  } catch {
    throw httpError(502, UNUSABLE);
  }
}

async function callAnthropic({ system, user }) {
  if (!env.LLM_API_KEY || !env.LLM_MODEL) throw httpError(503, NOT_CONFIGURED);

  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), env.LLM_TIMEOUT_MS);

  let body;
  try {
    const res = await fetch(ANTHROPIC_URL, {
      method: "POST",
      headers: {
        "x-api-key": env.LLM_API_KEY,
        "anthropic-version": ANTHROPIC_VERSION,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: env.LLM_MODEL,
        max_tokens: env.LLM_MAX_OUTPUT_TOKENS,
        system,
        messages: [{ role: "user", content: user }],
      }),
      signal: controller.signal,
    });

    logCall(res.status, startedAt);
    // The error body may echo request details; it is deliberately not read.
    if (!res.ok) throw httpError(502, UNAVAILABLE);
    body = await res.json();
  } catch (err) {
    if (err.statusCode) throw err;
    // Timeout (AbortError), network failure or an unreadable response.
    logCall(err.name === "AbortError" ? "timeout" : "network_error", startedAt);
    throw httpError(502, UNAVAILABLE);
  } finally {
    clearTimeout(timer);
  }

  // A cut-off or declined answer cannot be a complete JSON draft.
  if (body.stop_reason === "max_tokens" || body.stop_reason === "refusal") {
    throw httpError(502, UNUSABLE);
  }
  // Some models return a thinking block first, so look for the first text block.
  const textBlock = Array.isArray(body.content)
    ? body.content.find((block) => block.type === "text")
    : null;
  if (!textBlock || typeof textBlock.text !== "string") throw httpError(502, UNUSABLE);

  return parseJson(textBlock.text);
}

// generateJson({ system, user }) -> parsed object
async function generateJson({ system, user }) {
  if (env.LLM_PROVIDER === "anthropic") return callAnthropic({ system, user });

  if (env.LLM_PROVIDER === "mock" && env.NODE_ENV !== "production") {
    const startedAt = Date.now();
    logCall("mock", startedAt);
    return structuredClone(MOCK_DRAFT);
  }

  // Unknown provider, or the mock provider in production.
  throw httpError(503, NOT_CONFIGURED);
}

module.exports = { generateJson };
