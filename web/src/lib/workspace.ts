export interface ThinkerLocalConfig {
  workspaceToken: string;
  normApiKey: string;
  chatModel: string;
  searchModel: '' | 'deepseek-search' | 'openai-search';
  availableChatModels: string[];
  availableSearchModels: Array<'deepseek-search' | 'openai-search'>;
}

const STORAGE_KEY = 'thinker.config.v1';

function generateWorkspaceToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const b64 = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return `tk_${b64}`;
}

export function loadLocalConfig(): ThinkerLocalConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ThinkerLocalConfig>;
      const token =
        typeof parsed.workspaceToken === 'string' && parsed.workspaceToken.length >= 24
          ? parsed.workspaceToken
          : generateWorkspaceToken();
      const cfg: ThinkerLocalConfig = {
        workspaceToken: token,
        normApiKey: typeof parsed.normApiKey === 'string' ? parsed.normApiKey : '',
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
      if (token !== parsed.workspaceToken) saveLocalConfig(cfg);
      return cfg;
    }
  } catch {
    // ignore storage errors
  }
  const fresh: ThinkerLocalConfig = {
    workspaceToken: generateWorkspaceToken(),
    normApiKey: '',
    chatModel: '',
    searchModel: '',
    availableChatModels: [],
    availableSearchModels: [],
  };
  saveLocalConfig(fresh);
  return fresh;
}

export function saveLocalConfig(cfg: ThinkerLocalConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore quota errors
  }
}
