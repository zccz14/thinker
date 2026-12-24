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
  const text = await req.text();
  const byteLength = new TextEncoder().encode(text).byteLength;
  if (byteLength > maxBytes) {
    fail(413, 'payload_too_large', `Request body exceeds ${maxBytes} bytes`);
  }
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
