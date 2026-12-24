import { fail } from './http';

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

async function parseNormError(res: Response): Promise<{ code: string; message: string }> {
  const text = await res.text().catch(() => '');
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const errObj = asRecord(parsed.error) ?? parsed;
    const code =
      typeof errObj.code === 'string'
        ? errObj.code
        : typeof parsed.error === 'string'
          ? parsed.error
          : `norm_http_${res.status}`;
    const message =
      typeof errObj.message === 'string'
        ? errObj.message
        : typeof parsed.message === 'string'
          ? parsed.message
          : text.slice(0, 300) || `Norm returned HTTP ${res.status}`;
    return { code, message };
  } catch {
    return {
      code: `norm_http_${res.status}`,
      message: text.slice(0, 300) || `Norm returned HTTP ${res.status}`,
    };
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
  const res = await fetcher(`${cleanBaseUrl(baseUrl)}/v1/models`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json',
    },
  });
  if (!res.ok) {
    const err = await parseNormError(res);
    fail(res.status >= 400 && res.status < 500 ? res.status : 502, err.code, err.message);
  }
  const json = (await res.json()) as { data?: NormModelEntry[] };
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

  const res = await fetcher(`${cleanBaseUrl(baseUrl)}/v1/web-search`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ model, query }),
  });

  if (!res.ok) {
    const err = await parseNormError(res);
    fail(res.status >= 400 && res.status < 500 ? res.status : 502, err.code, err.message);
  }

  const json = (await res.json()) as Record<string, unknown>;
  const rawSources = Array.isArray(json.sources) ? json.sources : [];
  const sources: NormSearchSource[] = rawSources
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      ...item,
      url: typeof item.url === 'string' ? item.url.trim() : '',
      title: typeof item.title === 'string' ? item.title.trim() : undefined,
      snippet:
        typeof item.snippet === 'string'
          ? item.snippet.trim().slice(0, 360)
          : typeof item.content === 'string'
            ? item.content.trim().slice(0, 360)
            : typeof item.summary === 'string'
              ? item.summary.trim().slice(0, 360)
              : undefined,
    }))
    .filter((s) => s.url.startsWith('http://') || s.url.startsWith('https://'));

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
): NormChatResponse {
  const fromOutput = extractResponsesOutputText(payload?.output);
  const topOutputText =
    !fromOutput.text && typeof payload?.output_text === 'string' ? payload.output_text : '';
  const rawText = fromOutput.text || fallbackDeltaText || topOutputText;
  const content = stripReasoningMarkup(rawText);

  const incomplete = asRecord(payload?.incomplete_details);
  const finishReason =
    typeof incomplete?.reason === 'string'
      ? incomplete.reason
      : typeof payload?.status === 'string'
        ? payload.status
        : undefined;

  if (!content) {
    if (fromOutput.hasReasoning || sawReasoningStream || finishReason === 'max_output_tokens' || finishReason === 'incomplete') {
      fail(
        502,
        'norm_reasoning_exhausted',
        'Model spent its output budget on internal reasoning before producing a final answer. Please retry or switch models.',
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
    ...(finishReason ? { finishReason } : {}),
    usage: readResponsesUsage(payload),
  };
}

async function parseResponsesSse(
  res: Response,
  requestedModel: string,
): Promise<NormChatResponse> {
  const rawBody = await res.text();
  const lines = rawBody.split(/\r?\n/);

  let deltaText = '';
  let sawReasoning = false;
  let costNanos = 0;
  let terminalResponse: Record<string, unknown> | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const data = trimmed.slice(5).trim();
    if (!data || data === '[DONE]') continue;

    let frame: Record<string, unknown> | null = null;
    try {
      frame = asRecord(JSON.parse(data));
    } catch {
      continue;
    }
    if (!frame) continue;

    const frameCost = readCostFromObject(frame);
    if (frameCost > costNanos) costNanos = frameCost;

    const eventType = typeof frame.type === 'string' ? frame.type : '';

    if (eventType === 'response.failed' || eventType === 'error') {
      const respObj = asRecord(frame.response);
      const errObj = asRecord(frame.error) ?? asRecord(respObj?.error) ?? frame;
      const code = typeof errObj.code === 'string' ? errObj.code : 'norm_stream_error';
      const msg =
        typeof errObj.message === 'string'
          ? errObj.message
          : 'Norm Responses stream returned an error';
      fail(502, code, msg);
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

    if (
      eventType === 'response.completed' ||
      eventType === 'response.incomplete' ||
      eventType === 'response.done'
    ) {
      terminalResponse = asRecord(frame.response) ?? frame;
    }
  }

  return finalizeResponsesPayload(
    terminalResponse,
    deltaText,
    sawReasoning,
    requestedModel,
    costNanos,
    res.headers,
  );
}

/**
 * Call Norm via the native OpenAI Responses API (`POST /v1/responses`).
 *
 * Uses `stream: true` and `store: false` so every Norm upstream—including
 * zero-loss native `openai-responses` upstreams (`deepseek`, `openai-oauth`,
 * `github-copilot`, `openai-responses`) and cross-dialect bridged upstreams
 * (`anthropic`, `google-gemini`, `openai-chat`)—works uniformly with strict
 * separation between `reasoning` items and assistant `message` output.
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

  const body: Record<string, unknown> = {
    model: options.model,
    ...(instructions ? { instructions } : {}),
    input,
    stream: true,
    store: false,
  };
  if (typeof options.temperature === 'number') body.temperature = options.temperature;
  if (typeof options.maxTokens === 'number') body.max_output_tokens = options.maxTokens;
  if (options.jsonMode) {
    body.text = { format: { type: 'json_object' } };
  }

  const res = await fetcher(`${cleanBaseUrl(baseUrl)}/v1/responses`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const err = await parseNormError(res);
    fail(res.status >= 400 && res.status < 500 ? res.status : 502, err.code, err.message);
  }

  const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
  if (contentType.includes('text/event-stream')) {
    return parseResponsesSse(res, options.model);
  }

  const json = asRecord(await res.json());
  return finalizeResponsesPayload(json, '', false, options.model, 0, res.headers);
}

/** @deprecated Alias kept for internal readability; routes through `POST /v1/responses`. */
export const normChatComplete = normRespond;
