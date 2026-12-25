import type { ThinkerBlock, ThinkerMarkup } from './markup';

export type FocusTarget = 'title' | 'subtitle' | 'block';

export interface HistoryFocusState {
  target: FocusTarget;
  blockId: string | null;
  selectionStart?: number;
  selectionEnd?: number;
}

export interface FocusRestoreRequest extends HistoryFocusState {
  seq: number;
}

export interface DocumentHistorySnapshot {
  title: string;
  subtitle: string;
  markup: ThinkerMarkup;
  focus: HistoryFocusState;
}

export interface CommitHistoryOptions {
  mode: 'discrete' | 'coalesce';
  coalesceKey?: string;
  prevText?: string;
  nextText?: string;
  isComposing?: boolean;
  beforeFocus?: HistoryFocusState;
  now?: number;
}

export interface HistoryCounts {
  canUndo: boolean;
  canRedo: boolean;
  pastLength: number;
  futureLength: number;
}

function cloneBlock(b: ThinkerBlock): ThinkerBlock {
  return {
    ...b,
    aiSource: b.aiSource
      ? {
          ...b.aiSource,
          sources: b.aiSource.sources ? b.aiSource.sources.map((s) => ({ ...s })) : undefined,
        }
      : undefined,
  };
}

export function cloneSnapshot(snap: DocumentHistorySnapshot): DocumentHistorySnapshot {
  return {
    title: snap.title,
    subtitle: snap.subtitle,
    markup: {
      schema: snap.markup.schema,
      blocks: snap.markup.blocks.map(cloneBlock),
    },
    focus: { ...snap.focus },
  };
}

export function snapshotsContentEqual(
  a: Pick<DocumentHistorySnapshot, 'title' | 'subtitle' | 'markup'>,
  b: Pick<DocumentHistorySnapshot, 'title' | 'subtitle' | 'markup'>,
): boolean {
  if (a.title !== b.title || a.subtitle !== b.subtitle) return false;
  if (a.markup.schema !== b.markup.schema) return false;
  const ba = a.markup.blocks;
  const bb = b.markup.blocks;
  if (ba.length !== bb.length) return false;
  for (let i = 0; i < ba.length; i++) {
    const x = ba[i];
    const y = bb[i];
    if (
      x.id !== y.id ||
      x.kind !== y.kind ||
      x.depth !== y.depth ||
      x.text !== y.text ||
      x.origin !== y.origin ||
      x.aiSource?.originalText !== y.aiSource?.originalText ||
      x.aiSource?.workbenchKind !== y.aiSource?.workbenchKind ||
      (x.aiSource?.sources?.length ?? 0) !== (y.aiSource?.sources?.length ?? 0)
    ) {
      return false;
    }
  }
  return true;
}

function countNewlines(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) n++;
  }
  return n;
}

function shouldSplitTextCoalesce(
  prevText: string,
  nextText: string,
  isComposing?: boolean,
): boolean {
  if (isComposing) return false;
  const delta = nextText.length - prevText.length;
  if (Math.abs(delta) >= 12) return true;
  if (delta > 0 && countNewlines(nextText) > countNewlines(prevText)) {
    return true;
  }
  return false;
}

export function computeBeforeCaret(
  prevText: string,
  nextText: string,
  afterSelectionStart: number,
): number {
  const delta = nextText.length - prevText.length;
  const estimated = afterSelectionStart - delta;
  return Math.max(0, Math.min(prevText.length, estimated));
}

export function isCanvasUndoShortcut(e: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): 'undo' | 'redo' | null {
  const mod = e.metaKey || e.ctrlKey;
  if (!mod || e.altKey) return null;
  const lower = e.key.toLowerCase();
  if (lower === 'z') {
    return e.shiftKey ? 'redo' : 'undo';
  }
  if (lower === 'y' && e.ctrlKey && !e.metaKey && !e.shiftKey) {
    return 'redo';
  }
  return null;
}

interface EditableLikeElement {
  tagName?: string;
  isContentEditable?: boolean;
  closest?: (selector: string) => unknown;
  dataset?: Record<string, string | undefined>;
  value?: string;
  selectionStart?: number | null;
  selectionEnd?: number | null;
}

export function isExternalEditableElement(el: EditableLikeElement | null | undefined): boolean {
  if (!el || typeof el.tagName !== 'string') {
    return false;
  }
  if (typeof el.closest === 'function' && el.closest('[data-thinker-canvas-editor="true"]')) {
    return false;
  }
  const tag = el.tagName.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  return Boolean(el.isContentEditable);
}

export function readLiveCanvasFocus(fallbackBlockId: string | null): HistoryFocusState {
  const doc = (globalThis as { document?: { activeElement?: EditableLikeElement | null } }).document;
  const active = doc?.activeElement;
  if (active && typeof active.tagName === 'string' && active.tagName.toUpperCase() === 'TEXTAREA') {
    const valueLen = typeof active.value === 'string' ? active.value.length : 0;
    const field = active.dataset?.thinkerField;
    if (field === 'title' || field === 'subtitle') {
      return {
        target: field,
        blockId: fallbackBlockId,
        selectionStart: active.selectionStart ?? valueLen,
        selectionEnd: active.selectionEnd ?? valueLen,
      };
    }
    const blockId = active.dataset?.thinkerBlockId;
    if (blockId) {
      return {
        target: 'block',
        blockId,
        selectionStart: active.selectionStart ?? valueLen,
        selectionEnd: active.selectionEnd ?? valueLen,
      };
    }
  }
  return {
    target: 'block',
    blockId: fallbackBlockId,
  };
}

export class DocumentHistory {
  private past: DocumentHistorySnapshot[] = [];
  private present: DocumentHistorySnapshot | null = null;
  private future: DocumentHistorySnapshot[] = [];
  private lastCoalesceKey: string | null = null;
  private lastCommitAt = 0;
  private readonly maxEntries: number;
  private readonly coalesceWindowMs: number;
  private readonly onChange?: (counts: HistoryCounts) => void;

  constructor(options?: {
    maxEntries?: number;
    coalesceWindowMs?: number;
    onChange?: (counts: HistoryCounts) => void;
  }) {
    this.maxEntries = options?.maxEntries ?? 150;
    this.coalesceWindowMs = options?.coalesceWindowMs ?? 900;
    this.onChange = options?.onChange;
  }

  getCounts(): HistoryCounts {
    return {
      canUndo: this.past.length > 0,
      canRedo: this.future.length > 0,
      pastLength: this.past.length,
      futureLength: this.future.length,
    };
  }

  getPresent(): DocumentHistorySnapshot | null {
    return this.present ? cloneSnapshot(this.present) : null;
  }

  peekPast(): DocumentHistorySnapshot | null {
    const top = this.past[this.past.length - 1];
    return top ? cloneSnapshot(top) : null;
  }

  sealCoalesce(): void {
    this.lastCoalesceKey = null;
    this.lastCommitAt = 0;
  }

  reset(snapshot: DocumentHistorySnapshot | null): void {
    this.past = [];
    this.future = [];
    this.present = snapshot ? cloneSnapshot(snapshot) : null;
    this.lastCoalesceKey = null;
    this.lastCommitAt = 0;
    this.onChange?.(this.getCounts());
  }

  commit(next: DocumentHistorySnapshot, options: CommitHistoryOptions): boolean {
    if (!this.present) {
      this.present = cloneSnapshot(next);
      this.onChange?.(this.getCounts());
      return false;
    }

    if (snapshotsContentEqual(this.present, next)) {
      this.present = {
        ...this.present,
        focus: { ...next.focus },
      };
      return false;
    }

    const now = options.now ?? Date.now();
    const canCoalesce =
      options.mode === 'coalesce' &&
      Boolean(options.coalesceKey) &&
      this.lastCoalesceKey === options.coalesceKey &&
      this.past.length > 0 &&
      now - this.lastCommitAt <= this.coalesceWindowMs &&
      !shouldSplitTextCoalesce(
        options.prevText ?? '',
        options.nextText ?? '',
        options.isComposing,
      );

    if (canCoalesce) {
      this.future = [];
      this.present = cloneSnapshot(next);
      this.lastCommitAt = now;
      this.onChange?.(this.getCounts());
      return true;
    }

    const beforeEntry = cloneSnapshot(this.present);
    if (options.beforeFocus) {
      beforeEntry.focus = { ...options.beforeFocus };
    }
    this.past.push(beforeEntry);
    if (this.past.length > this.maxEntries) {
      this.past.shift();
    }
    this.future = [];
    this.present = cloneSnapshot(next);

    if (options.mode === 'coalesce' && options.coalesceKey) {
      this.lastCoalesceKey = options.coalesceKey;
      this.lastCommitAt = now;
    } else {
      this.lastCoalesceKey = null;
      this.lastCommitAt = 0;
    }

    this.onChange?.(this.getCounts());
    return true;
  }

  undo(currentFocus?: HistoryFocusState): DocumentHistorySnapshot | null {
    if (!this.present || this.past.length === 0) return null;
    const prev = this.past.pop()!;
    const redoEntry = cloneSnapshot(this.present);
    if (currentFocus) {
      redoEntry.focus = { ...currentFocus };
    }
    this.future.push(redoEntry);
    this.present = cloneSnapshot(prev);
    this.lastCoalesceKey = null;
    this.lastCommitAt = 0;
    this.onChange?.(this.getCounts());
    return cloneSnapshot(this.present);
  }

  redo(currentFocus?: HistoryFocusState): DocumentHistorySnapshot | null {
    if (!this.present || this.future.length === 0) return null;
    const next = this.future.pop()!;
    const undoEntry = cloneSnapshot(this.present);
    if (currentFocus) {
      undoEntry.focus = { ...currentFocus };
    }
    this.past.push(undoEntry);
    this.present = cloneSnapshot(next);
    this.lastCoalesceKey = null;
    this.lastCommitAt = 0;
    this.onChange?.(this.getCounts());
    return cloneSnapshot(this.present);
  }
}

export function reorderBlocks(
  blocks: ThinkerBlock[],
  fromIndex: number,
  toIndex: number,
): ThinkerBlock[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= blocks.length ||
    toIndex >= blocks.length
  ) {
    return blocks;
  }
  const next = [...blocks];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}
