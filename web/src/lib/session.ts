import { ApiError, type DocumentRecord } from './api';
import type { DocumentStats, ThinkerMarkupV2 } from './markup';

export type SaveStatus = 'saved' | 'dirty' | 'saving' | 'conflict' | 'error';

export interface EditorSession {
  workspaceToken: string;
  documentId: string;
  title: string;
  subtitle: string;
  markup: ThinkerMarkupV2;
  serverRevision: number;
  editVersion: number;
  savedVersion: number;
  saveStatus: SaveStatus;
  conflictServerRevision?: number;
  lastError?: string;
}

export interface SaveDocumentRequest {
  workspaceToken: string;
  documentId: string;
  title: string;
  subtitle: string;
  markup: ThinkerMarkupV2;
  expectedRevision: number;
}

export interface SaveDocumentResponse {
  document: DocumentRecord;
  stats: DocumentStats;
}

export type SaveDocumentFn = (req: SaveDocumentRequest) => Promise<SaveDocumentResponse>;

export interface FlushResult {
  ok: boolean;
  reason?: 'no_session' | 'conflict' | 'error' | 'superseded';
  errorMessage?: string;
}

export function createEditorSession(workspaceToken: string, doc: DocumentRecord): EditorSession {
  return {
    workspaceToken,
    documentId: doc.id,
    title: doc.title,
    subtitle: doc.subtitle,
    markup: doc.markup,
    serverRevision: doc.revision,
    editVersion: 0,
    savedVersion: 0,
    saveStatus: 'saved',
  };
}

export function mutateEditorSession(
  session: EditorSession,
  patch: {
    title?: string;
    subtitle?: string;
    markup?: ThinkerMarkupV2;
  },
): EditorSession {
  return {
    ...session,
    title: patch.title ?? session.title,
    subtitle: patch.subtitle ?? session.subtitle,
    markup: patch.markup ?? session.markup,
    editVersion: session.editVersion + 1,
    saveStatus: session.saveStatus === 'conflict' ? 'conflict' : 'dirty',
    lastError: undefined,
  };
}

export function isSessionDirty(session: EditorSession | null): boolean {
  return Boolean(session && session.editVersion > session.savedVersion);
}

export function isSameSessionTarget(
  session: EditorSession | null,
  workspaceToken: string,
  documentId: string,
): boolean {
  return Boolean(
    session &&
      session.workspaceToken === workspaceToken &&
      session.documentId === documentId,
  );
}

/**
 * Single-flight serialized persistence coordinator bound to an EditorSession.
 * Guarantees:
 * 1. Never sends concurrent PUTs for the same session.
 * 2. Never writes Document A's draft into Document B or Workspace B.
 * 3. Preserves edits typed while a PUT is in flight by tracking editVersion vs savedVersion.
 * 4. Never bypasses CAS on 409 Conflict — surfaces explicit conflict state instead.
 */
export class DocumentSaveCoordinator {
  private session: EditorSession | null = null;
  private inFlight: Promise<FlushResult> | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly saveFn: SaveDocumentFn;
  private readonly debounceMs: number;
  private readonly onSessionChange: (session: EditorSession | null) => void;
  private readonly onPersisted?: (res: SaveDocumentResponse, session: EditorSession) => void;

  constructor(options: {
    saveFn: SaveDocumentFn;
    debounceMs?: number;
    onSessionChange: (session: EditorSession | null) => void;
    onPersisted?: (res: SaveDocumentResponse, session: EditorSession) => void;
  }) {
    this.saveFn = options.saveFn;
    this.debounceMs = options.debounceMs ?? 800;
    this.onSessionChange = options.onSessionChange;
    this.onPersisted = options.onPersisted;
  }

  getSession(): EditorSession | null {
    return this.session;
  }

  clearDebounce(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  /**
   * Replace the active session after flush() has settled (or when user explicitly discards/reloads).
   */
  setSession(next: EditorSession | null): void {
    this.clearDebounce();
    this.session = next;
    this.onSessionChange(next);
  }

  /**
   * Apply a local edit to the active session and schedule a debounced save.
   */
  applyEdit(patch: { title?: string; subtitle?: string; markup?: ThinkerMarkupV2 }): EditorSession | null {
    if (!this.session) return null;
    const next = mutateEditorSession(this.session, patch);
    this.session = next;
    this.onSessionChange(next);
    if (next.saveStatus !== 'conflict') {
      this.scheduleDebouncedSave();
    }
    return next;
  }

  scheduleDebouncedSave(): void {
    this.clearDebounce();
    if (!this.session || this.session.saveStatus === 'conflict') return;
    if (this.debounceMs <= 0) {
      void this.flush();
      return;
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.flush();
    }, this.debounceMs);
  }

  /**
   * Wait for any in-flight save and serialize remaining dirty edits until savedVersion === editVersion
   * or a conflict/error halts persistence.
   */
  async flush(): Promise<FlushResult> {
    this.clearDebounce();
    if (this.inFlight) {
      return this.inFlight;
    }
    const run = this.drainQueue().finally(() => {
      if (this.inFlight === run) {
        this.inFlight = null;
      }
    });
    this.inFlight = run;
    return run;
  }

  private async drainQueue(): Promise<FlushResult> {
    while (true) {
      const current = this.session;
      if (!current) {
        return { ok: true, reason: 'no_session' };
      }
      if (current.saveStatus === 'conflict') {
        return {
          ok: false,
          reason: 'conflict',
          errorMessage: current.lastError ?? 'Revision conflict',
        };
      }
      if (current.editVersion <= current.savedVersion) {
        if (current.saveStatus !== 'saved') {
          this.session = { ...current, saveStatus: 'saved', lastError: undefined };
          this.onSessionChange(this.session);
        }
        return { ok: true };
      }

      const snapshot: SaveDocumentRequest & { targetEditVersion: number } = {
        workspaceToken: current.workspaceToken,
        documentId: current.documentId,
        title: current.title,
        subtitle: current.subtitle,
        markup: current.markup,
        expectedRevision: current.serverRevision,
        targetEditVersion: current.editVersion,
      };

      this.session = { ...current, saveStatus: 'saving', lastError: undefined };
      this.onSessionChange(this.session);

      try {
        const res = await this.saveFn({
          workspaceToken: snapshot.workspaceToken,
          documentId: snapshot.documentId,
          title: snapshot.title,
          subtitle: snapshot.subtitle,
          markup: snapshot.markup,
          expectedRevision: snapshot.expectedRevision,
        });

        const latest = this.session;
        if (!isSameSessionTarget(latest, snapshot.workspaceToken, snapshot.documentId) || !latest) {
          return { ok: false, reason: 'superseded' };
        }

        const nextSavedVersion = Math.max(latest.savedVersion, snapshot.targetEditVersion);
        const stillDirty = latest.editVersion > nextSavedVersion;
        const updated: EditorSession = {
          ...latest,
          serverRevision: res.document.revision,
          savedVersion: nextSavedVersion,
          saveStatus: stillDirty ? 'dirty' : 'saved',
          conflictServerRevision: undefined,
          lastError: undefined,
        };
        this.session = updated;
        this.onSessionChange(updated);
        this.onPersisted?.(res, updated);

        if (!stillDirty) {
          return { ok: true };
        }
        // Loop immediately to persist edits typed while the previous PUT was in flight
      } catch (err) {
        const latest = this.session;
        if (!isSameSessionTarget(latest, snapshot.workspaceToken, snapshot.documentId) || !latest) {
          return { ok: false, reason: 'superseded' };
        }

        if (err instanceof ApiError && err.status === 409) {
          const details =
            err.details && typeof err.details === 'object'
              ? (err.details as Record<string, unknown>)
              : null;
          const serverRev =
            typeof details?.serverRevision === 'number'
              ? details.serverRevision
              : typeof details?.currentRevision === 'number'
                ? details.currentRevision
                : undefined;
          const conflicted: EditorSession = {
            ...latest,
            saveStatus: 'conflict',
            conflictServerRevision: serverRev,
            lastError: err.message,
          };
          this.session = conflicted;
          this.onSessionChange(conflicted);
          return { ok: false, reason: 'conflict', errorMessage: err.message };
        }

        const msg = err instanceof Error ? err.message : 'Save failed';
        const errored: EditorSession = {
          ...latest,
          saveStatus: 'error',
          lastError: msg,
        };
        this.session = errored;
        this.onSessionChange(errored);
        return { ok: false, reason: 'error', errorMessage: msg };
      }
    }
  }
}
