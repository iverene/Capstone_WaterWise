import { geminiClients, GEMINI_MODELS, isGeminiConfigured } from "../config/gemini.js";
import { recordAiQuotaLimit, recordAiGenerationSuccess, trackAiAnalysisRun } from "./aiStatusService.js";

// Shared by predictions and recommendations. Cooldowns are process-local;
// they reduce repeated failed calls, while Google enforces the actual quota.
const keyCooldowns = new Map();
const modelCooldowns = new Map();
const quotaCooldowns = new Map();

function failurePolicy(error) {
  let detail;
  try { detail = JSON.parse(String(error.message)).error; } catch { /* SDK/network error. */ }
  const status = Number(error.status ?? detail?.code) || 0;
  if (status === 401 || status === 403 ||
      (status === 400 && /API_KEY_INVALID|API key not valid|API_KEY_EXPIRED/i.test(String(error.message)))) {
    return { reason: "authentication", scope: "key", cooldownMs: 15 * 60 * 1000 };
  }
  if (status === 429) {
    // Quotas can be model-specific: do not disable all models for this key.
    const retryInfo = detail?.details?.find((entry) => entry["@type"]?.endsWith("RetryInfo"));
    const retrySeconds = Number.parseFloat(retryInfo?.retryDelay);
    return { reason: "quota", scope: "model", cooldownMs: Math.max(5 * 60 * 1000,
      Number.isFinite(retrySeconds) ? Math.min(retrySeconds * 1000, 24 * 60 * 60 * 1000) : 0) };
  }
  if (status === 404) return { reason: "model unavailable", scope: "model", cooldownMs: 60 * 60 * 1000 };
  if (status === 408 || status >= 500 || (!status &&
      (error instanceof TypeError || /fetch failed|network|timeout|timed out|abort/i.test(String(error.message))))) {
    return { reason: "temporary service failure", scope: "model", cooldownMs: 60 * 1000 };
  }
  return null;
}

export function generateGeminiContent(prompt, parseResponse) {
  return trackAiAnalysisRun(() => generateContent(prompt, parseResponse));
}

async function generateContent(prompt, parseResponse) {
  if (!isGeminiConfigured()) throw new Error("Gemini API is not configured.");
  const waitingUntil = [];
  for (const model of GEMINI_MODELS) {
    for (const { label, client } of geminiClients) {
      const pair = `${label}:${model}`;
      const blockedUntil = Math.max(keyCooldowns.get(label) ?? 0, modelCooldowns.get(pair) ?? 0);
      if (blockedUntil > Date.now()) {
        if ((quotaCooldowns.get(pair) ?? 0) > Date.now()) recordAiQuotaLimit(label);
        waitingUntil.push(blockedUntil);
        continue;
      }

      let response;
      try {
        response = await client.models.generateContent({ model, contents: prompt });
      } catch (error) {
        const policy = failurePolicy(error);
        if (!policy) {
          // Do not leak SDK error messages, credentials, or prompts into logs/API responses.
          throw new Error("Gemini rejected the generation request. Check the request configuration.");
        }
        const retryAt = Date.now() + policy.cooldownMs;
        if (policy.scope === "key") keyCooldowns.set(label, retryAt);
        else modelCooldowns.set(pair, retryAt);
        if (policy.reason === "quota") {
          quotaCooldowns.set(pair, retryAt);
          recordAiQuotaLimit(label);
        }
        waitingUntil.push(retryAt);
        console.warn(`Gemini ${label}/${model}: ${policy.reason}; trying another available key/model.`);
        continue;
      }

      try {
        const text = typeof response.text === "function" ? response.text() : response.text;
        const result = parseResponse(text);
        recordAiGenerationSuccess(label);
        console.log(`Gemini generation succeeded using ${label}/${model}.`);
        return result;
      } catch {
        const retryAt = Date.now() + 60 * 1000;
        modelCooldowns.set(pair, retryAt);
        waitingUntil.push(retryAt);
        console.warn(`Gemini ${label}/${model}: invalid response; trying another available key/model.`);
      }
    }
  }

  const error = new Error("Gemini generation is temporarily unavailable for the configured keys/models. Stored results are unchanged.");
  error.statusCode = 503;
  error.retryAfterSeconds = Math.max(1, Math.ceil((Math.min(...waitingUntil) - Date.now()) / 1000));
  throw error;
}
