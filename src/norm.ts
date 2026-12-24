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

async function parseNormError(res: Response): Promise<{ code: string; message: string }> {
  const text = await res.text().catch(() => '');
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const errObj =
      parsed.error && typeof parsed.error === 'object'
        ? (parsed.error as Record<string, unknown>)
        : parsed;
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

function readCostNanos(payload: Record<string, unknown>, headers: Headers): number {
  const normObj =
    payload.norm && typeof payload.norm === 'object'
      ? (payload.norm as Record<string, unknown>)
      : null;
  if (normObj && typeof normObj.fee_nanos === 'number' && Number.isFinite(normObj.fee_nanos)) {
    return Math.max(0, Math.round(normObj.fee_nanos));
  }
  if (typeof payload.cost_usd_nanos === 'number' && Number.isFinite(payload.cost_usd_nanos)) {
    return Math.max(0, Math.round(payload.cost_usd_nanos));
  }
  const headerFee = headers.get('x-norm-fee-nanos');
  if (headerFee) {
    const parsed = Number(headerFee);
    if (Number.isFinite(parsed)) return Math.max(0, Math.round(parsed));
  }
  return 0;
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
          ? item.snippet.trim()
          : typeof item.content === 'string'
            ? item.content.trim().slice(0, 600)
            : typeof item.summary === 'string'
              ? item.summary.trim().slice(0, 600)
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

export async function normChatComplete(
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
    Accept: 'application/json',
  };
  if (options.sessionId) {
    headers['session-id'] = options.sessionId;
  }

  const body: Record<string, unknown> = {
    model: options.model,
    messages: options.messages,
    stream: false,
  };
  if (typeof options.temperature === 'number') body.temperature = options.temperature;
  if (typeof options.maxTokens === 'number') body.max_tokens = options.maxTokens;
  if (options.jsonMode) body.response_format = { type: 'json_object' };

  const res = await fetcher(`${cleanBaseUrl(baseUrl)}/v1/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const err = await parseNormError(res);
    fail(res.status >= 400 && res.status < 500 ? res.status : 502, err.code, err.message);
  }

  const json = (await res.json()) as Record<string, unknown>;
  const choices = Array.isArray(json.choices) ? json.choices : [];
  const first = choices[0] as Record<string, unknown> | undefined;
  const msg = first?.message as Record<string, unknown> | undefined;
  const content = typeof msg?.content === 'string' ? msg.content : '';
  if (!content.trim()) {
    fail(502, 'norm_empty_response', 'Norm returned an empty completion');
  }

  const rawUsage =
    json.usage && typeof json.usage === 'object' ? (json.usage as Record<string, unknown>) : {};
  const promptTokens = typeof rawUsage.prompt_tokens === 'number' ? rawUsage.prompt_tokens : 0;
  const completionTokens =
    typeof rawUsage.completion_tokens === 'number' ? rawUsage.completion_tokens : 0;
  const totalTokens =
    typeof rawUsage.total_tokens === 'number'
      ? rawUsage.total_tokens
      : promptTokens + completionTokens;

  return {
    content,
    model: typeof json.model === 'string' ? json.model : options.model,
    costNanos: readCostNanos(json, res.headers),
    usage: { promptTokens, completionTokens, totalTokens },
  };
}
