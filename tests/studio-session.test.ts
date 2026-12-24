import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type DocumentRecord } from '../web/src/lib/api';
import { computeLocalStats, type ThinkerMarkupV2 } from '../web/src/lib/markup';
import {
  createEditorSession,
  DocumentSaveCoordinator,
  type SaveDocumentRequest,
  type SaveDocumentResponse,
} from '../web/src/lib/session';
import {
  loadLocalConfig,
  saveLocalConfig,
  validateWorkspaceToken,
} from '../web/src/lib/workspace';

function deferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeDoc(id: string, title: string, revision = 1): DocumentRecord {
  const markup: ThinkerMarkupV2 = {
    schema: 'thinker-markup/v2',
    blocks: [
      {
        id: 'b1',
        kind: 'question',
        depth: 0,
        text: `Question for ${title}`,
        origin: 'human',
        updatedAt: '2026-12-24T00:00:00.000Z',
      },
    ],
  };
  return {
    id,
    title,
    subtitle: '',
    markup,
    revision,
    createdAt: 1000,
    updatedAt: 1000,
  };
}

describe('EditorSession & DocumentSaveCoordinator (P0 race prevention)', () => {
  it('flushes Document A completely before switching to Document B without cross-doc overwrite', async () => {
    const calls: SaveDocumentRequest[] = [];
    const coordinator = new DocumentSaveCoordinator({
      debounceMs: 500,
      saveFn: async (req) => {
        calls.push(req);
        const doc: DocumentRecord = {
          id: req.documentId,
          title: req.title,
          subtitle: req.subtitle,
          markup: req.markup,
          revision: req.expectedRevision + 1,
          createdAt: 1000,
          updatedAt: 2000,
        };
        return { document: doc, stats: computeLocalStats(req.markup) };
      },
      onSessionChange: () => {},
    });

    coordinator.setSession(createEditorSession('tok_alpha_12345678901234567890', makeDoc('doc_a', 'Alpha', 1)));
    coordinator.applyEdit({ title: 'Alpha Edited' });

    const flushRes = await coordinator.flush();
    expect(flushRes.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].documentId).toBe('doc_a');
    expect(calls[0].title).toBe('Alpha Edited');
    expect(calls[0].expectedRevision).toBe(1);

    // Now switch to Document B; no stale timer for A can fire into B
    coordinator.setSession(createEditorSession('tok_alpha_12345678901234567890', makeDoc('doc_b', 'Beta', 3)));
    expect(coordinator.getSession()?.documentId).toBe('doc_b');
    expect(coordinator.getSession()?.saveStatus).toBe('saved');
    expect(calls).toHaveLength(1);
  });

  it('serializes edits typed while a PUT is in flight so zero keystrokes are lost', async () => {
    const calls: SaveDocumentRequest[] = [];
    const gates = [deferred<SaveDocumentResponse>(), deferred<SaveDocumentResponse>()];

    const coordinator = new DocumentSaveCoordinator({
      debounceMs: 500,
      saveFn: async (req) => {
        const idx = calls.length;
        calls.push(req);
        return gates[idx].promise;
      },
      onSessionChange: () => {},
    });

    const doc = makeDoc('doc_race', 'v1', 1);
    coordinator.setSession(createEditorSession('tok_alpha_12345678901234567890', doc));
    coordinator.applyEdit({ title: 'v2' });

    // Start PUT #1
    const flushPromise = coordinator.flush();
    expect(calls).toHaveLength(1);
    expect(calls[0].title).toBe('v2');
    expect(calls[0].expectedRevision).toBe(1);

    // User keeps typing while PUT #1 is still in flight!
    coordinator.applyEdit({ title: 'v3 typed mid-flight' });
    expect(coordinator.getSession()?.editVersion).toBe(2);

    // Resolve PUT #1 with revision 2 -> coordinator must NOT mark saved; must immediately send PUT #2 with expectedRevision=2
    gates[0].resolve({
      document: { ...doc, title: 'v2', revision: 2 },
      stats: computeLocalStats(doc.markup),
    });

    // Wait a microtask for PUT #2 to launch
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toHaveLength(2);
    expect(calls[1].title).toBe('v3 typed mid-flight');
    expect(calls[1].expectedRevision).toBe(2);

    gates[1].resolve({
      document: { ...doc, title: 'v3 typed mid-flight', revision: 3 },
      stats: computeLocalStats(doc.markup),
    });

    const result = await flushPromise;
    expect(result.ok).toBe(true);
    expect(coordinator.getSession()?.saveStatus).toBe('saved');
    expect(coordinator.getSession()?.serverRevision).toBe(3);
    expect(coordinator.getSession()?.savedVersion).toBe(2);
  });

  it('halts on 409 Conflict without ever sending an unconditional overwrite', async () => {
    const calls: SaveDocumentRequest[] = [];
    const coordinator = new DocumentSaveCoordinator({
      debounceMs: 500,
      saveFn: async (req) => {
        calls.push(req);
        throw new ApiError(409, 'revision_conflict', 'Document modified elsewhere', {
          serverRevision: 5,
        });
      },
      onSessionChange: () => {},
    });

    coordinator.setSession(createEditorSession('tok_alpha_12345678901234567890', makeDoc('doc_c', 'Orig', 2)));
    coordinator.applyEdit({ title: 'Local Change' });

    const res = await coordinator.flush();
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('conflict');
    expect(calls).toHaveLength(1);
    expect(calls[0].expectedRevision).toBe(2);
    expect(coordinator.getSession()?.saveStatus).toBe('conflict');
    expect(coordinator.getSession()?.conflictServerRevision).toBe(5);

    // Subsequent edits or flushes must NOT fire another PUT until user resolves conflict
    coordinator.applyEdit({ title: 'More edits during conflict' });
    const res2 = await coordinator.flush();
    expect(res2.ok).toBe(false);
    expect(res2.reason).toBe('conflict');
    expect(calls).toHaveLength(1);
  });
});

describe('Workspace BYOK localStorage hygiene & token validation (P0-04, P1-04)', () => {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
  };

  afterEach(() => {
    store.clear();
    vi.unstubAllGlobals();
  });

  it('defaults normApiKey to memory-only and scrubs legacy persisted keys on startup', () => {
    vi.stubGlobal('localStorage', mockStorage);
    store.set(
      'thinker.config.v1',
      JSON.stringify({
        workspaceToken: 'tk_valid_workspace_token_1234567890',
        normApiKey: 'sk-norm-legacy-secret-must-be-scrubbed',
        chatModel: 'gpt-5.2',
        searchModel: '',
        availableChatModels: ['gpt-5.2'],
        availableSearchModels: [],
      }),
    );

    const loaded = loadLocalConfig();
    expect(loaded.legacyKeyScrubbed).toBe(true);
    expect(loaded.config.persistNormApiKey).toBe(false);
    expect(loaded.config.normApiKey).toBe('');
    expect(store.get('thinker.config.v1')).not.toContain('sk-norm-legacy-secret');

    // Saving with persistNormApiKey=false must NEVER persist normApiKey
    const res1 = saveLocalConfig({
      ...loaded.config,
      normApiKey: 'sk-norm-session-only-secret',
      persistNormApiKey: false,
    });
    expect(res1.ok).toBe(true);
    expect(store.get('thinker.config.v1')).not.toContain('sk-norm-session-only-secret');

    // Explicitly opting into persistNormApiKey=true stores it; opting back out scrubs it
    const res2 = saveLocalConfig({
      ...loaded.config,
      normApiKey: 'sk-norm-opted-in-secret',
      persistNormApiKey: true,
    });
    expect(res2.ok).toBe(true);
    expect(store.get('thinker.config.v1')).toContain('sk-norm-opted-in-secret');

    const res3 = saveLocalConfig({
      ...loaded.config,
      normApiKey: 'sk-norm-opted-in-secret',
      persistNormApiKey: false,
    });
    expect(res3.ok).toBe(true);
    expect(store.get('thinker.config.v1')).not.toContain('sk-norm-opted-in-secret');
  });

  it('validates workspace tokens strictly and detects unavailable storage', () => {
    expect(validateWorkspaceToken('short')).toEqual({ ok: false, reason: 'too_short' });
    expect(validateWorkspaceToken('a'.repeat(161))).toEqual({ ok: false, reason: 'too_long' });
    expect(validateWorkspaceToken('tk_valid_token_with space_123456')).toEqual({
      ok: false,
      reason: 'invalid_chars',
    });
    expect(validateWorkspaceToken('tk_包含中文字符的非ASCII令牌1234567890')).toEqual({
      ok: false,
      reason: 'invalid_chars',
    });
    expect(validateWorkspaceToken('tk_valid_ASCII-token_1234567890')).toEqual({
      ok: true,
      token: 'tk_valid_ASCII-token_1234567890',
    });

    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    });
    const saved = saveLocalConfig({
      workspaceToken: 'tk_valid_ASCII-token_1234567890',
      normApiKey: '',
      persistNormApiKey: false,
      chatModel: '',
      searchModel: '',
      availableChatModels: [],
      availableSearchModels: [],
    });
    expect(saved.ok).toBe(false);
    expect(saved.storageUnavailable).toBe(true);
  });
});
