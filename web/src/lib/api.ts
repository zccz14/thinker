import type { DocumentStats, ThinkerMarkupV1 } from './markup';

export interface DocumentSummary {
  id: string;
  title: string;
  subtitle: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
  blockCount: number;
  charCount: number;
}

export interface DocumentRecord {
  id: string;
  title: string;
  subtitle: string;
  markup: ThinkerMarkupV1;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface WorkbenchEntryRecord {
  id: string;
  documentId: string;
  blockId: string;
  kind: 'research' | 'deduction' | 'dialogue' | 'audit';
  prompt: string;
  payload: unknown;
  model: string;
  costNanos: number;
  createdAt: number;
}

export interface StyleSampleRecord {
  id: string;
  documentId: string;
  blockId: string;
  aiText: string;
  humanText: string;
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface NormModelsResponse {
  normBaseUrl: string;
  chatModels: string[];
  searchModels: Array<'deepseek-search' | 'openai-search'>;
  allModels: string[];
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function requestJson<T>(
  path: string,
  options: {
    method?: string;
    workspaceToken?: string;
    normApiKey?: string;
    body?: unknown;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.workspaceToken) headers.Authorization = `Bearer ${options.workspaceToken}`;
  if (options.normApiKey) headers['X-Norm-Api-Key'] = options.normApiKey;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(path, {
    method: options.method ?? 'GET',
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });

  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    parsed = {};
  }

  if (!res.ok) {
    const code = typeof parsed.error === 'string' ? parsed.error : `http_${res.status}`;
    const msg =
      typeof parsed.message === 'string' ? parsed.message : `Request failed (${res.status})`;
    throw new ApiError(res.status, code, msg);
  }
  return parsed as T;
}

export function listDocumentsApi(workspaceToken: string) {
  return requestJson<{ items: DocumentSummary[] }>('/api/documents', { workspaceToken });
}

export function createDocumentApi(
  workspaceToken: string,
  payload: { title: string; subtitle: string; markup: ThinkerMarkupV1 },
) {
  return requestJson<{ document: DocumentRecord; stats: DocumentStats }>('/api/documents', {
    method: 'POST',
    workspaceToken,
    body: payload,
  });
}

export function getDocumentApi(workspaceToken: string, id: string) {
  return requestJson<{
    document: DocumentRecord;
    stats: DocumentStats;
    workbench: WorkbenchEntryRecord[];
  }>(`/api/documents/${encodeURIComponent(id)}`, { workspaceToken });
}

export function saveDocumentApi(
  workspaceToken: string,
  id: string,
  payload: {
    title: string;
    subtitle: string;
    markup: ThinkerMarkupV1;
    expectedRevision?: number;
  },
) {
  return requestJson<{ document: DocumentRecord; stats: DocumentStats }>(
    `/api/documents/${encodeURIComponent(id)}`,
    { method: 'PUT', workspaceToken, body: payload },
  );
}

export function deleteDocumentApi(workspaceToken: string, id: string) {
  return requestJson<{ deleted: boolean }>(`/api/documents/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    workspaceToken,
  });
}

export function listStyleSamplesApi(workspaceToken: string) {
  return requestJson<{ items: StyleSampleRecord[] }>('/api/style-samples', { workspaceToken });
}

export function toggleStyleSamplePinApi(workspaceToken: string, id: string, pinned: boolean) {
  return requestJson<{ ok: boolean }>(`/api/style-samples/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    workspaceToken,
    body: { pinned },
  });
}

export function deleteStyleSampleApi(workspaceToken: string, id: string) {
  return requestJson<{ deleted: boolean }>(`/api/style-samples/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    workspaceToken,
  });
}

export function fetchNormModelsApi(normApiKey: string) {
  return requestJson<NormModelsResponse>('/api/norm/models', { normApiKey });
}

export function runResearchApi(
  workspaceToken: string,
  normApiKey: string,
  body: {
    documentId: string;
    blockId: string;
    model: string;
    searchModel?: string;
    userFocus?: string;
    lang: 'zh' | 'en';
    title: string;
    markup: ThinkerMarkupV1;
  },
) {
  return requestJson<{ entry: WorkbenchEntryRecord }>('/api/ai/research', {
    method: 'POST',
    workspaceToken,
    normApiKey,
    body,
  });
}

export function runDeduceApi(
  workspaceToken: string,
  normApiKey: string,
  body: {
    documentId: string;
    blockId: string;
    model: string;
    userPrompt?: string;
    lang: 'zh' | 'en';
    title: string;
    markup: ThinkerMarkupV1;
  },
) {
  return requestJson<{ entry: WorkbenchEntryRecord }>('/api/ai/deduce', {
    method: 'POST',
    workspaceToken,
    normApiKey,
    body,
  });
}

export function runDialogueApi(
  workspaceToken: string,
  normApiKey: string,
  body: {
    documentId: string;
    blockId: string;
    model: string;
    message: string;
    history: Array<{ role: 'user' | 'assistant'; content: string }>;
    lang: 'zh' | 'en';
    title: string;
    markup: ThinkerMarkupV1;
  },
) {
  return requestJson<{ entry: WorkbenchEntryRecord }>('/api/ai/dialogue', {
    method: 'POST',
    workspaceToken,
    normApiKey,
    body,
  });
}

export function runAuditApi(
  workspaceToken: string,
  normApiKey: string,
  body: {
    documentId: string;
    model: string;
    lang: 'zh' | 'en';
    title: string;
    markup: ThinkerMarkupV1;
  },
) {
  return requestJson<{ entry: WorkbenchEntryRecord; stats: DocumentStats }>('/api/ai/audit', {
    method: 'POST',
    workspaceToken,
    normApiKey,
    body,
  });
}
