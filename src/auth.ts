import { fail } from './http';

const WORKSPACE_TOKEN_MIN_LEN = 24;
const WORKSPACE_TOKEN_MAX_LEN = 160;
const NORM_KEY_MAX_LEN = 256;

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function requireWorkspaceHash(req: Request): Promise<string> {
  const raw = req.headers.get('authorization')?.trim() ?? '';
  const match = raw.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim() ?? '';
  if (
    token.length < WORKSPACE_TOKEN_MIN_LEN ||
    token.length > WORKSPACE_TOKEN_MAX_LEN ||
    !/^[A-Za-z0-9._-]+$/.test(token)
  ) {
    fail(
      401,
      'workspace_token_required',
      'A valid workspace bearer token is required in Authorization: Bearer <token>',
    );
  }
  return sha256Hex(`thinker-ws-v1:${token}`);
}

export function requireNormApiKey(req: Request): string {
  const key = req.headers.get('x-norm-api-key')?.trim() ?? '';
  if (!key) {
    fail(
      401,
      'norm_api_key_required',
      'Norm API Key is required. Configure your sk-norm-... key in Thinker Settings.',
    );
  }
  if (!key.startsWith('sk-norm-') || key.length > NORM_KEY_MAX_LEN) {
    fail(
      400,
      'norm_api_key_invalid',
      'Invalid Norm API Key format. Expected a Norm consumer token starting with sk-norm-.',
    );
  }
  return key;
}
