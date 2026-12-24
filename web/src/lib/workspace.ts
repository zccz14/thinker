export interface ThinkerLocalConfig {
  workspaceToken: string;
  normApiKey: string;
  persistNormApiKey: boolean;
  chatModel: string;
  searchModel: '' | 'deepseek-search' | 'openai-search';
  availableChatModels: string[];
  availableSearchModels: Array<'deepseek-search' | 'openai-search'>;
}

export interface SaveConfigResult {
  ok: boolean;
  storageUnavailable: boolean;
}

export type TokenValidationResult =
  | { ok: true; token: string }
  | { ok: false; reason: 'too_short' | 'too_long' | 'invalid_chars' };

const STORAGE_KEY = 'thinker.config.v1';

export function createWorkspaceToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const b64 = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return `tk_${b64}`;
}

export function validateWorkspaceToken(raw: string): TokenValidationResult {
  const token = raw.trim();
  if (token.length < 24) return { ok: false, reason: 'too_short' };
  if (token.length > 160) return { ok: false, reason: 'too_long' };
  // Must be printable non-whitespace ASCII so Authorization Bearer header never throws
  if (!/^[\x21-\x7e]+$/.test(token)) return { ok: false, reason: 'invalid_chars' };
  return { ok: true, token };
}

function serializePersistedConfig(cfg: ThinkerLocalConfig): string {
  const persisted: Record<string, unknown> = {
    workspaceToken: cfg.workspaceToken,
    persistNormApiKey: cfg.persistNormApiKey,
    chatModel: cfg.chatModel,
    searchModel: cfg.searchModel,
    availableChatModels: cfg.availableChatModels,
    availableSearchModels: cfg.availableSearchModels,
  };
  // BYOK default is memory-only; only write normApiKey when the user explicitly opted in
  if (cfg.persistNormApiKey && cfg.normApiKey) {
    persisted.normApiKey = cfg.normApiKey;
  }
  return JSON.stringify(persisted);
}

export function saveLocalConfig(cfg: ThinkerLocalConfig): SaveConfigResult {
  const serialized = serializePersistedConfig(cfg);
  try {
    localStorage.setItem(STORAGE_KEY, serialized);
    const readBack = localStorage.getItem(STORAGE_KEY);
    if (readBack !== serialized) {
      return { ok: false, storageUnavailable: true };
    }
    return { ok: true, storageUnavailable: false };
  } catch {
    return { ok: false, storageUnavailable: true };
  }
}

export function loadLocalConfig(): { config: ThinkerLocalConfig; storageWarning: boolean; legacyKeyScrubbed: boolean } {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ThinkerLocalConfig> & Record<string, unknown>;
      const validToken =
        typeof parsed.workspaceToken === 'string'
          ? validateWorkspaceToken(parsed.workspaceToken)
          : { ok: false as const, reason: 'too_short' as const };
      const token = validToken.ok ? validToken.token : createWorkspaceToken();
      const persistNormApiKey = parsed.persistNormApiKey === true;
      const hadLegacyKey =
        !persistNormApiKey && typeof parsed.normApiKey === 'string' && parsed.normApiKey.length > 0;

      const cfg: ThinkerLocalConfig = {
        workspaceToken: token,
        normApiKey:
          persistNormApiKey && typeof parsed.normApiKey === 'string' ? parsed.normApiKey : '',
        persistNormApiKey,
        chatModel: typeof parsed.chatModel === 'string' ? parsed.chatModel : '',
        searchModel:
          parsed.searchModel === 'deepseek-search' || parsed.searchModel === 'openai-search'
            ? parsed.searchModel
            : '',
        availableChatModels: Array.isArray(parsed.availableChatModels)
          ? parsed.availableChatModels.filter((x): x is string => typeof x === 'string')
          : [],
        availableSearchModels: Array.isArray(parsed.availableSearchModels)
          ? parsed.availableSearchModels.filter(
              (x): x is 'deepseek-search' | 'openai-search' =>
                x === 'deepseek-search' || x === 'openai-search',
            )
          : [],
      };

      let storageWarning = false;
      if (token !== parsed.workspaceToken || hadLegacyKey) {
        storageWarning = !saveLocalConfig(cfg).ok;
      }
      return { config: cfg, storageWarning, legacyKeyScrubbed: hadLegacyKey };
    }
  } catch {
    // fall through to fresh config
  }

  const fresh: ThinkerLocalConfig = {
    workspaceToken: createWorkspaceToken(),
    normApiKey: '',
    persistNormApiKey: false,
    chatModel: '',
    searchModel: '',
    availableChatModels: [],
    availableSearchModels: [],
  };
  const saved = saveLocalConfig(fresh);
  return { config: fresh, storageWarning: !saved.ok, legacyKeyScrubbed: false };
}
