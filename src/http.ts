export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function fail(status: number, code: string, message: string, details?: unknown): never {
  throw new HttpError(status, code, message, details);
}

/**
 * Redact potential bearer/API credentials from any external or diagnostic string
 * before returning to clients or writing to storage.
 */
export function redactSecrets(input: string): string {
  return input
    .replace(/\bsk-norm-[A-Za-z0-9._-]{4,}/gi, '[REDACTED_NORM_KEY]')
    .replace(/\btk_[A-Za-z0-9._-]{16,}/g, '[REDACTED_WORKSPACE_TOKEN]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi, 'Bearer [REDACTED]');
}

/**
 * Read a bounded UTF-8 text body from a Fetch Request or Response stream,
 * aborting immediately if incoming bytes exceed `maxBytes`.
 */
export async function readBoundedText(
  streamable: { body: ReadableStream<Uint8Array> | null; text: () => Promise<string> },
  maxBytes: number,
  onLimitExceeded: () => never,
): Promise<string> {
  if (!streamable.body) {
    const text = await streamable.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) onLimitExceeded();
    return text;
  }

  const reader = streamable.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        onLimitExceeded();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8').decode(merged);
}

export async function readJsonBody<T = Record<string, unknown>>(
  req: Request,
  maxBytes: number,
): Promise<T> {
  const lenHeader = req.headers.get('content-length');
  if (lenHeader) {
    const parsedLen = Number(lenHeader);
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      fail(413, 'payload_too_large', `Request body exceeds ${maxBytes} bytes`);
    }
  }

  const text = await readBoundedText(req, maxBytes, () =>
    fail(413, 'payload_too_large', `Request body exceeds ${maxBytes} bytes`),
  );

  try {
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      fail(400, 'invalid_json_object', 'Request body must be a JSON object');
    }
    return parsed as T;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    fail(400, 'invalid_json', 'Malformed JSON body');
  }
}

export function randomId(prefix: string): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${hex}`;
}

export function hashBlockText(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  let h = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    h ^= normalized.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `h_${(h >>> 0).toString(16).padStart(8, '0')}_${normalized.length}`;
}
