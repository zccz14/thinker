import { fail, HttpError, readBoundedText, redactSecrets } from './http';
import { sanitizeHttpUrl } from './markup';

export type SearchModel = 'deepseek-search' | 'openai-search';

export interface NormModelEntry {
  id: string;
  owned_by?: string;
}

export interface NormModelsResult {
  chatModels: string[];
  searchModels: SearchModel[];
  allModels: string[];
}

export interface NormSearchSource {
  url: string;
  title?: string;
  snippet?: string;
  content?: string;
  published_date?: string;
  [key: string]: unknown;
}

export interface NormSearchResponse {
  model: SearchModel;
  query: string;
  sources: NormSearchSource[];
  costNanos: number;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface NormChatResponse {
  content: string;
  model: string;
  costNanos: number;
  finishReason?: string;
  usage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
}

const KNOWN_SEARCH_MODELS = new Set<string>(['deepseek-search', 'openai-search']);
const NON_CHAT_PREFIXES = ['whisper', 'tts-', 'dall-e', 'gpt-image', 'text-embedding', 'omni-moderation'];
const MAX_NORM_RESPONSE_BYTES = 4 * 1024 * 1024;
const MODELS_TIMEOUT_MS = 15_000;
const SEARCH_TIMEOUT_MS = 25_000;
const RESPOND_TIMEOUT_MS = 120_000;
export const MAX_AUTO_OUTPUT_TOKENS = 32_768;

function cleanBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '');
}

/**
 * Strip inline reasoning / thinking tags (e.g. `<think>...</think>`) as a
 * defense-in-depth safeguard for any upstream that still emits inline tags.
 */
export function stripReasoningMarkup(raw: string): string {
  let text = raw.replace(/<(think|thinking|thought|reasoning)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  text = text.replace(/<(think|thinking|thought|reasoning)\b[^>]*>[\s\S]*$/gi, '');
  return text.trim();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractMessageContentParts(rawContent: unknown): string {
  if (typeof rawContent === 'string') return rawContent;
  if (!Array.isArray(rawContent)) return '';
  return rawContent
    .map((part) => {
      if (typeof part === 'string') return part;
      const p = asRecord(part);
      if (!p) return '';
      const partType = typeof p.type === 'string' ? p.type.toLowerCase() : '';
      if (
        partType === 'thinking' ||
        partType === 'thought' ||
        partType === 'reasoning' ||
        partType === 'reasoning_text' ||
        partType === 'summary_text'
      ) {
        return '';
      }
      if (typeof p.text === 'string') return p.text;
      if (typeof p.output_text === 'string') return p.output_text;
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

/**
 * Extract assistant message text from an OpenAI Responses `output[]` array,
 * strictly skipping `type === 'reasoning'` items so chain-of-thought never
 * mixes into user-facing text.
 */
export function extractResponsesOutputText(output: unknown): {
  text: string;
  hasReasoning: boolean;
} {
  if (!Array.isArray(output)) return { text: '', hasReasoning: false };
  const chunks: string[] = [];
  let hasReasoning = false;

  for (const rawItem of output) {
    const item = asRecord(rawItem);
    if (!item) continue;
    const itemType = typeof item.type === 'string' ? item.type : '';
    if (itemType === 'reasoning') {
      hasReasoning = true;
      continue;
    }
    if (itemType === 'message' || (!itemType && item.role === 'assistant')) {
      const text = extractMessageContentParts(item.content);
      if (text) chunks.push(text);
    }
  }
  return { text: chunks.join('\n'), hasReasoning };
}

function safeUpstreamErrorMessage(status: number): { code: string; message: string } {
  switch (status) {
    case 400:
      return { code: 'norm_bad_request', message: 'Norm rejected the request parameters (HTTP 400).' };
    case 401:
      return { code: 'norm_unauthorized', message: 'Invalid or revoked Norm API key (HTTP 401).' };
    case 402:
      return { code: 'norm_insufficient_balance', message: 'Insufficient Norm account balance (HTTP 402).' };
    case 403:
      return { code: 'norm_forbidden', message: 'This Norm API key is not authorized for the requested model (HTTP 403).' };
    case 404:
      return { code: 'norm_model_not_found', message: 'Requested Norm model or endpoint was not found (HTTP 404).' };
    case 429:
      return { code: 'norm_rate_limited', message: 'Norm rate limit reached; retry shortly (HTTP 429).' };
    case 504:
      return { code: 'norm_timeout', message: 'Norm upstream timed out (HTTP 504).' };
    default:
      return {
        code: `norm_http_${status}`,
        message: `Norm upstream request failed (HTTP ${status}).`,
      };
  }
}

async function parseNormError(
  res: Response,
  attemptedMaxTokens?: number,
): Promise<{ code: string; message: string; suggestedMaxTokens: number | null }> {
  // Drain body safely up to 8 KiB so connections close cleanly, but never persist raw third-party payloads
  const raw = await readBoundedText(res, 8192, () => {
    throw new Error('error_body_truncated');
  }).catch(() => '');
  const fallback = safeUpstreamErrorMessage(res.status);
  const suggestedMaxTokens =
    res.status === 400 && typeof attemptedMaxTokens === 'number'
      ? resolveLowerMaxTokensFromError(raw, attemptedMaxTokens)
      : null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const errObj = asRecord(parsed.error) ?? parsed;
    const rawCode =
      typeof errObj.code === 'string' && /^[a-z0-9_.-]{2,64}$/i.test(errObj.code)
        ? errObj.code
        : fallback.code;
    return { code: rawCode, message: redactSecrets(fallback.message), suggestedMaxTokens };
  } catch {
    return { ...fallback, suggestedMaxTokens };
  }
}

async function fetchWithTimeout(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetcher(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof HttpError) throw err;
    const isAbort =
      (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) ||
      controller.signal.aborted;
    if (isAbort) {
      fail(504, 'norm_timeout', `Norm request timed out after ${Math.round(timeoutMs / 1000)}s`);
    }
    fail(502, 'norm_network_error', 'Failed to reach Norm upstream service');
  } finally {
    clearTimeout(timer);
  }
}

function readCostFromObject(obj: Record<string, unknown> | null): number {
  if (!obj) return 0;
  const normObj = asRecord(obj.norm);
  if (normObj && typeof normObj.fee_nanos === 'number' && Number.isFinite(normObj.fee_nanos)) {
    return Math.max(0, Math.round(normObj.fee_nanos));
  }
  if (typeof obj.cost_usd_nanos === 'number' && Number.isFinite(obj.cost_usd_nanos)) {
    return Math.max(0, Math.round(obj.cost_usd_nanos));
  }
  const usageObj = asRecord(obj.usage);
  if (usageObj && typeof usageObj.cost_usd_nanos === 'number' && Number.isFinite(usageObj.cost_usd_nanos)) {
    return Math.max(0, Math.round(usageObj.cost_usd_nanos));
  }
  const respObj = asRecord(obj.response);
  if (respObj) {
    const nested = readCostFromObject(respObj);
    if (nested > 0) return nested;
  }
  return 0;
}

function readCostNanos(payload: Record<string, unknown> | null, headers: Headers): number {
  const fromBody = readCostFromObject(payload);
  if (fromBody > 0) return fromBody;
  const headerFee = headers.get('x-norm-fee-nanos');
  if (headerFee) {
    const parsed = Number(headerFee);
    if (Number.isFinite(parsed)) return Math.max(0, Math.round(parsed));
  }
  return 0;
}

function readResponsesUsage(payload: Record<string, unknown> | null): {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
} {
  const rawUsage = asRecord(payload?.usage) ?? {};
  const promptTokens =
    typeof rawUsage.input_tokens === 'number'
      ? rawUsage.input_tokens
      : typeof rawUsage.prompt_tokens === 'number'
        ? rawUsage.prompt_tokens
        : 0;
  const completionTokens =
    typeof rawUsage.output_tokens === 'number'
      ? rawUsage.output_tokens
      : typeof rawUsage.completion_tokens === 'number'
        ? rawUsage.completion_tokens
        : 0;
  const totalTokens =
    typeof rawUsage.total_tokens === 'number'
      ? rawUsage.total_tokens
      : promptTokens + completionTokens;
  return { promptTokens, completionTokens, totalTokens };
}

export async function listNormModels(
  baseUrl: string,
  apiKey: string,
  fetcher: typeof fetch = fetch,
): Promise<NormModelsResult> {
  const res = await fetchWithTimeout(
    fetcher,
    `${cleanBaseUrl(baseUrl)}/v1/models`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
      },
    },
    MODELS_TIMEOUT_MS,
  );
  if (!res.ok) {
    const err = await parseNormError(res);
    fail(res.status >= 400 && res.status < 500 ? res.status : 502, err.code, err.message);
  }
  const rawText = await readBoundedText(res, MAX_NORM_RESPONSE_BYTES, () =>
    fail(502, 'norm_response_too_large', 'Norm model catalog response exceeded size limit'),
  );
  const json = JSON.parse(rawText) as { data?: NormModelEntry[] };
  const rawIds = Array.isArray(json.data)
    ? json.data
        .map((m) => (typeof m?.id === 'string' ? m.id.trim() : ''))
        .filter((id) => id.length > 0)
    : [];
  const allModels = Array.from(new Set(rawIds)).sort();
  const searchModels = allModels.filter((id): id is SearchModel => KNOWN_SEARCH_MODELS.has(id));
  const chatModels = allModels.filter(
    (id) =>
      !KNOWN_SEARCH_MODELS.has(id) &&
      !NON_CHAT_PREFIXES.some((prefix) => id.toLowerCase().startsWith(prefix)),
  );
  return { chatModels, searchModels, allModels };
}

export async function normWebSearch(
  baseUrl: string,
  apiKey: string,
  model: SearchModel,
  rawQuery: string,
  fetcher: typeof fetch = fetch,
): Promise<NormSearchResponse> {
  const query =
    model === 'deepseek-search' ? rawQuery.trim().slice(0, 120) : rawQuery.trim().slice(0, 240);
  if (!query) {
    fail(400, 'search_query_empty', 'Search query cannot be empty');
  }

  const res = await fetchWithTimeout(
    fetcher,
    `${cleanBaseUrl(baseUrl)}/v1/web-search`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ model, query }),
    },
    SEARCH_TIMEOUT_MS,
  );

  if (!res.ok) {
    const err = await parseNormError(res);
    fail(res.status >= 400 && res.status < 500 ? res.status : 502, err.code, err.message);
  }

  const rawText = await readBoundedText(res, MAX_NORM_RESPONSE_BYTES, () =>
    fail(502, 'norm_response_too_large', 'Norm web search response exceeded size limit'),
  );
  const json = JSON.parse(rawText) as Record<string, unknown>;
  const rawSources = Array.isArray(json.sources) ? json.sources : [];
  const sources: NormSearchSource[] = [];

  for (const item of rawSources) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const safeUrl = sanitizeHttpUrl(rec.url);
    if (!safeUrl) continue;
    sources.push({
      ...rec,
      url: safeUrl,
      title: typeof rec.title === 'string' ? rec.title.trim() : undefined,
      snippet:
        typeof rec.snippet === 'string'
          ? rec.snippet.trim().slice(0, 600)
          : typeof rec.content === 'string'
            ? rec.content.trim().slice(0, 600)
            : typeof rec.summary === 'string'
              ? rec.summary.trim().slice(0, 600)
              : undefined,
    });
  }

  return {
    model,
    query,
    sources,
    costNanos: readCostNanos(json, res.headers),
  };
}

function finalizeResponsesPayload(
  payload: Record<string, unknown> | null,
  fallbackDeltaText: string,
  sawReasoningStream: boolean,
  requestedModel: string,
  costNanos: number,
  headers: Headers,
  requireCompletedTerminal: boolean,
): NormChatResponse {
  if (!payload && requireCompletedTerminal) {
    fail(
      502,
      'norm_stream_truncated',
      'Norm stream ended before a terminal response.completed event was received.',
    );
  }

  const status = typeof payload?.status === 'string' ? payload.status.toLowerCase() : '';
  if (status === 'failed' || status === 'cancelled' || status === 'canceled') {
    fail(502, 'norm_upstream_failed', `Norm response terminated with status "${status}".`);
  }
  if (status === 'incomplete') {
    const incomplete = asRecord(payload?.incomplete_details);
    const reason = typeof incomplete?.reason === 'string' ? incomplete.reason : 'incomplete';
    const partialCost = Math.max(costNanos, readCostNanos(payload, headers));
    if (reason === 'max_output_tokens') {
      const reasoningExhausted = sawReasoningStream || !fallbackDeltaText.trim();
      fail(
        502,
        reasoningExhausted ? 'norm_reasoning_exhausted' : 'norm_max_output_tokens',
        reasoningExhausted
          ? 'Model spent its output budget on internal reasoning before completing the answer. Please retry or switch models.'
          : 'Norm response hit max_output_tokens before completing the answer. Please retry with a shorter focus or switch models.',
        { reason: 'max_output_tokens', costNanos: partialCost },
      );
    }
    fail(502, 'norm_incomplete_response', `Norm response ended incomplete (${reason}).`);
  }
  if (requireCompletedTerminal && status && status !== 'completed') {
    fail(502, 'norm_incomplete_response', `Norm response did not complete (status "${status}").`);
  }

  const fromOutput = extractResponsesOutputText(payload?.output);
  const topOutputText =
    !fromOutput.text && typeof payload?.output_text === 'string' ? payload.output_text : '';
  const rawText = fromOutput.text || fallbackDeltaText || topOutputText;
  const content = stripReasoningMarkup(rawText);

  if (!content) {
    if (fromOutput.hasReasoning || sawReasoningStream) {
      const partialCost = Math.max(costNanos, readCostNanos(payload, headers));
      fail(
        502,
        'norm_reasoning_exhausted',
        'Model spent its output budget on internal reasoning before producing a final answer. Please retry or switch models.',
        { reason: 'max_output_tokens', costNanos: partialCost },
      );
    }
    fail(502, 'norm_empty_response', 'Norm returned an empty response');
  }

  const resolvedCost = Math.max(costNanos, readCostNanos(payload, headers));
  const model =
    typeof payload?.model === 'string' && payload.model.trim()
      ? payload.model
      : requestedModel;

  return {
    content,
    model,
    costNanos: resolvedCost,
    ...(status ? { finishReason: status } : {}),
    usage: readResponsesUsage(payload),
  };
}

/**
 * Parse an SSE stream according to the Server-Sent Events specification:
 * split on blank lines, join multi-line `data:` fields per event, require a
 * valid terminal completion event, and reject failed/incomplete/truncated streams.
 */
async function parseResponsesSse(
  res: Response,
  requestedModel: string,
): Promise<NormChatResponse> {
  const rawBody = await readBoundedText(res, MAX_NORM_RESPONSE_BYTES, () =>
    fail(502, 'norm_response_too_large', 'Norm SSE stream exceeded size limit'),
  );

  // Split by blank line (\r\n\r\n or \n\n) into discrete SSE event blocks
  const eventBlocks = rawBody.split(/\r?\n\r?\n/);

  let deltaText = '';
  let sawReasoning = false;
  let costNanos = 0;
  let terminalResponse: Record<string, unknown> | null = null;
  let sawTerminalEvent = false;
  let malformedFrameCount = 0;

  for (const block of eventBlocks) {
    if (!block.trim()) continue;
    const dataLines: string[] = [];
    let eventName = '';

    for (const rawLine of block.split(/\r?\n/)) {
      if (rawLine.startsWith(':')) continue;
      if (rawLine.startsWith('event:')) {
        eventName = rawLine.slice(6).trim();
      } else if (rawLine.startsWith('data:')) {
        const val = rawLine.slice(5);
        dataLines.push(val.startsWith(' ') ? val.slice(1) : val);
      }
    }

    if (dataLines.length === 0) continue;
    const data = dataLines.join('\n').trim();
    if (!data || data === '[DONE]') continue;

    let frame: Record<string, unknown> | null = null;
    try {
      frame = asRecord(JSON.parse(data));
    } catch {
      malformedFrameCount += 1;
      continue;
    }
    if (!frame) continue;

    const frameCost = readCostFromObject(frame);
    if (frameCost > costNanos) costNanos = frameCost;

    const eventType = typeof frame.type === 'string' ? frame.type : eventName;

    if (eventType === 'response.failed' || eventType === 'error') {
      fail(502, 'norm_stream_error', 'Norm Responses stream returned an upstream error');
    }

    if (eventType === 'response.incomplete') {
      const respObj = asRecord(frame.response) ?? frame;
      const incomplete = asRecord(respObj.incomplete_details);
      const reason = typeof incomplete?.reason === 'string' ? incomplete.reason : 'incomplete';
      const partialCost = Math.max(costNanos, readCostNanos(respObj, res.headers));
      if (reason === 'max_output_tokens') {
        const reasoningExhausted = sawReasoning || !deltaText.trim();
        fail(
          502,
          reasoningExhausted ? 'norm_reasoning_exhausted' : 'norm_max_output_tokens',
          reasoningExhausted
            ? 'Model spent its output budget on internal reasoning before completing the answer. Please retry or switch models.'
            : 'Norm stream ended incomplete (max_output_tokens).',
          { reason: 'max_output_tokens', costNanos: partialCost },
        );
      }
      fail(502, 'norm_incomplete_response', `Norm stream ended incomplete (${reason}).`);
    }

    if (
      eventType === 'response.reasoning_text.delta' ||
      eventType === 'response.reasoning_summary_text.delta' ||
      eventType === 'response.reasoning_summary_part.added'
    ) {
      sawReasoning = true;
      continue;
    }

    if (eventType === 'response.output_text.delta') {
      const delta =
        typeof frame.delta === 'string'
          ? frame.delta
          : typeof frame.delta_text === 'string'
            ? frame.delta_text
            : '';
      if (delta) deltaText += delta;
      continue;
    }

    if (eventType === 'response.output_item.done') {
      const item = asRecord(frame.item);
      if (item?.type === 'reasoning') {
        sawReasoning = true;
      }
      continue;
    }

    if (eventType === 'response.completed' || eventType === 'response.done') {
      sawTerminalEvent = true;
      terminalResponse = asRecord(frame.response) ?? frame;
    }
  }

  if (!sawTerminalEvent) {
    fail(
      502,
      malformedFrameCount > 0 ? 'norm_stream_corrupted' : 'norm_stream_truncated',
      'Norm SSE stream ended before response.completed was received.',
    );
  }

  return finalizeResponsesPayload(
    terminalResponse,
    deltaText,
    sawReasoning,
    requestedModel,
    costNanos,
    res.headers,
    true,
  );
}

/**
 * Call Norm via the native OpenAI Responses API (`POST /v1/responses`).
 */
export async function normRespond(
  baseUrl: string,
  apiKey: string,
  options: {
    model: string;
    messages: ChatMessage[];
    temperature?: number;
    maxTokens?: number;
    jsonMode?: boolean;
    sessionId?: string;
  },
  fetcher: typeof fetch = fetch,
): Promise<NormChatResponse> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    Accept: 'text/event-stream, application/json',
  };
  if (options.sessionId) {
    headers['session-id'] = options.sessionId;
  }

  const instructions = options.messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content.trim())
    .filter(Boolean)
    .join('\n\n');

  const input = options.messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.content,
    }));

  const sendOnce = async (maxTokensOverride?: number): Promise<NormChatResponse> => {
    const body: Record<string, unknown> = {
      model: options.model,
      ...(instructions ? { instructions } : {}),
      input,
      stream: true,
      store: false,
    };
    if (typeof options.temperature === 'number') body.temperature = options.temperature;
    if (typeof maxTokensOverride === 'number') body.max_output_tokens = maxTokensOverride;
    if (options.jsonMode) {
      body.text = { format: { type: 'json_object' } };
    }

    const res = await fetchWithTimeout(
      fetcher,
      `${cleanBaseUrl(baseUrl)}/v1/responses`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      },
      RESPOND_TIMEOUT_MS,
    );

    if (!res.ok) {
      const err = await parseNormError(res, maxTokensOverride);
      fail(
        res.status >= 400 && res.status < 500 ? res.status : 502,
        err.code,
        err.message,
        err.suggestedMaxTokens !== null
          ? { suggestedMaxTokens: err.suggestedMaxTokens }
          : undefined,
      );
    }

    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    if (contentType.includes('text/event-stream')) {
      return parseResponsesSse(res, options.model);
    }

    const rawText = await readBoundedText(res, MAX_NORM_RESPONSE_BYTES, () =>
      fail(502, 'norm_response_too_large', 'Norm JSON response exceeded size limit'),
    );
    let json: Record<string, unknown> | null = null;
    try {
      json = asRecord(JSON.parse(rawText));
    } catch {
      fail(502, 'norm_invalid_json', 'Norm returned malformed JSON response');
    }
    return finalizeResponsesPayload(json, '', false, options.model, 0, res.headers, true);
  };

  let currentMaxTokens = options.maxTokens;
  let accumulatedCostNanos = 0;
  let escalatedUp = false;
  let steppedDown = false;

  while (true) {
    try {
      const result = await sendOnce(currentMaxTokens);
      if (accumulatedCostNanos > 0) {
        return { ...result, costNanos: result.costNanos + accumulatedCostNanos };
      }
      return result;
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;

      // Adapt downward if a specific model enforces a lower max_output_tokens ceiling (HTTP 400)
      if (err.status === 400 && !steppedDown && typeof currentMaxTokens === 'number') {
        const errDetails = asRecord(err.details);
        const lower =
          typeof errDetails?.suggestedMaxTokens === 'number'
            ? errDetails.suggestedMaxTokens
            : resolveLowerMaxTokensFromError(err.message, currentMaxTokens);
        if (lower !== null) {
          steppedDown = true;
          escalatedUp = true;
          currentMaxTokens = lower;
          continue;
        }
      }

      // Escalate upward once if reasoning/long output hit max_output_tokens
      if (
        (err.code === 'norm_max_output_tokens' || err.code === 'norm_reasoning_exhausted') &&
        !escalatedUp &&
        typeof currentMaxTokens === 'number' &&
        currentMaxTokens < MAX_AUTO_OUTPUT_TOKENS
      ) {
        const details = asRecord(err.details);
        const priorCost = typeof details?.costNanos === 'number' ? details.costNanos : 0;
        accumulatedCostNanos += Math.max(0, priorCost);
        escalatedUp = true;
        currentMaxTokens = Math.min(MAX_AUTO_OUTPUT_TOKENS, Math.max(currentMaxTokens * 2, 16_384));
        continue;
      }

      throw err;
    }
  }
}

export function resolveLowerMaxTokensFromError(
  message: string,
  attemptedMax: number,
): number | null {
  if (!/max(?:_output|_completion)?_tokens|maxOutputTokens/i.test(message)) {
    return null;
  }
  const patterns = [
    /(?:<=|at most|maximum(?:\s+(?:is|of|allowed|value))?|exceeds?(?:\s+the)?(?:\s+model(?:'s)?)?(?:\s+maximum)?|limit(?:\s+of)?|up to|max(?:\s+is)?)\s*[:=]?\s*(\d{3,6})/i,
    /\[\s*1\s*,\s*(\d{3,6})\s*\]/,
    />\s*(\d{3,6})\b/,
  ];
  for (const re of patterns) {
    const m = message.match(re);
    if (m) {
      const cap = Number(m[1]);
      if (Number.isInteger(cap) && cap >= 1024 && cap < attemptedMax) {
        return cap;
      }
    }
  }
  if (attemptedMax > 8192) return 8192;
  if (attemptedMax > 4096) return 4096;
  return null;
}

/** @deprecated Alias kept for internal readability; routes through `POST /v1/responses`. */
export const normChatComplete = normRespond;
