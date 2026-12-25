import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { DragDropProvider } from '@dnd-kit/react';
import { isSortable } from '@dnd-kit/react/sortable';
import { Layers, Sparkles, X } from 'lucide-react';
import type { FocusRestoreRequest } from '../lib/history';
import { useI18n, type DictKey } from '../lib/i18n';
import {
  BLOCK_KINDS,
  MAX_SUBTITLE_CHARS,
  MAX_TITLE_CHARS,
  sanitizeHttpUrl,
  type BlockDepth,
  type BlockKind,
  type ThinkerBlock,
} from '../lib/markup';
import {
  AutoResizeTextarea,
  SortableAtomRow,
  kindIcon,
  type TextEditMeta,
} from './SortableAtomRow';
import { Button, Dialog } from './ui/primitives';

export type { TextEditMeta };

export function EssayCanvas({
  title,
  subtitle,
  blocks,
  focusedBlockId,
  focusRequest,
  selectedFactIds,
  highlightedBlockIds,
  scrollTargetBlockId,
  workbenchCountByBlock,
  onChangeTitle,
  onChangeSubtitle,
  onFocusBlock,
  onToggleSelectFact,
  onClearSelectedFacts,
  onSummonInduction,
  onUpdateBlockText,
  onConvertBlockKindAndText,
  onUpdateBlockKind,
  onUpdateBlockDepth,
  onMoveBlock,
  onReorderBlock,
  onInsertBlockBelow,
  onDeleteBlock,
  onUndo,
  onRedo,
  onSealHistory,
  onSummonWorkbench,
}: {
  title: string;
  subtitle: string;
  blocks: ThinkerBlock[];
  focusedBlockId: string | null;
  focusRequest: FocusRestoreRequest | null;
  selectedFactIds: Set<string>;
  highlightedBlockIds: Set<string>;
  scrollTargetBlockId: string | null;
  workbenchCountByBlock: Map<string, number>;
  onChangeTitle: (val: string, meta: TextEditMeta) => void;
  onChangeSubtitle: (val: string, meta: TextEditMeta) => void;
  onFocusBlock: (blockId: string) => void;
  onToggleSelectFact: (blockId: string) => void;
  onClearSelectedFacts: () => void;
  onSummonInduction: (autoRun: boolean) => void;
  onUpdateBlockText: (blockId: string, text: string, meta: TextEditMeta) => void;
  onConvertBlockKindAndText: (
    blockId: string,
    kind: BlockKind,
    text: string,
    meta: TextEditMeta,
  ) => void;
  onUpdateBlockKind: (blockId: string, kind: BlockKind) => void;
  onUpdateBlockDepth: (blockId: string, depth: BlockDepth) => void;
  onMoveBlock: (blockId: string, direction: 'up' | 'down') => void;
  onReorderBlock: (fromIndex: number, toIndex: number) => void;
  onInsertBlockBelow: (afterBlockId: string, kind?: BlockKind, depth?: BlockDepth) => string;
  onDeleteBlock: (blockId: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onSealHistory: () => void;
  onSummonWorkbench: (
    blockId: string,
    preferredTab?: 'deduction' | 'research',
    autoRunIfEmpty?: boolean,
  ) => void;
}) {
  const { t } = useI18n();
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const titleRef = useRef<HTMLTextAreaElement | null>(null);
  const subtitleRef = useRef<HTMLTextAreaElement | null>(null);
  const blockRefs = useRef<Map<string, HTMLTextAreaElement>>(new Map());
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const lastFocusSeqRef = useRef<number>(0);
  const [pendingFocusId, setPendingFocusId] = useState<string | null>(null);
  const [inspectBlock, setInspectBlock] = useState<ThinkerBlock | null>(null);

  useEffect(() => {
    const root = canvasRef.current;
    if (!root) return;
    const onBeforeInput = (e: Event) => {
      const ie = e as InputEvent;
      if (ie.inputType === 'historyUndo') {
        e.preventDefault();
        onUndo();
      } else if (ie.inputType === 'historyRedo') {
        e.preventDefault();
        onRedo();
      }
    };
    root.addEventListener('beforeinput', onBeforeInput);
    return () => root.removeEventListener('beforeinput', onBeforeInput);
  }, [onUndo, onRedo]);

  useEffect(() => {
    if (!pendingFocusId) return;
    const el = blockRefs.current.get(pendingFocusId);
    if (el) {
      el.focus();
      const len = el.value.length;
      el.setSelectionRange(len, len);
      setPendingFocusId(null);
    }
  }, [pendingFocusId, blocks]);

  useLayoutEffect(() => {
    if (!focusRequest || focusRequest.seq === lastFocusSeqRef.current) return;
    const el =
      focusRequest.target === 'title'
        ? titleRef.current
        : focusRequest.target === 'subtitle'
          ? subtitleRef.current
          : focusRequest.blockId
            ? blockRefs.current.get(focusRequest.blockId) ?? null
            : null;
    if (!el) return;
    lastFocusSeqRef.current = focusRequest.seq;
    el.focus();
    const maxLen = el.value.length;
    const start = Math.max(0, Math.min(maxLen, focusRequest.selectionStart ?? maxLen));
    const end = Math.max(start, Math.min(maxLen, focusRequest.selectionEnd ?? start));
    el.setSelectionRange(start, end);
  }, [focusRequest, blocks, title, subtitle]);

  useEffect(() => {
    if (!scrollTargetBlockId) return;
    const row = rowRefs.current.get(scrollTargetBlockId);
    if (row) row.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [scrollTargetBlockId]);

  const kindOptions = BLOCK_KINDS.map((k) => ({
    value: k,
    label: t(`kind_${k}` as DictKey),
  }));

  function handleSmartTextChange(block: ThinkerBlock, nextVal: string, meta: TextEditMeta) {
    const triggers: Array<[string[], BlockKind]> = [
      [['@ '], 'fact'],
      [['! ', '！ '], 'claim'],
      [['? ', '？ '], 'question'],
    ];
    for (const [prefixes, targetKind] of triggers) {
      for (const prefix of prefixes) {
        if (nextVal.startsWith(prefix)) {
          const stripped = nextVal.slice(prefix.length);
          const shiftedStart = Math.max(0, meta.selectionStart - prefix.length);
          const shiftedEnd = Math.max(shiftedStart, meta.selectionEnd - prefix.length);
          onConvertBlockKindAndText(block.id, targetKind, stripped, {
            ...meta,
            selectionStart: shiftedStart,
            selectionEnd: shiftedEnd,
          });
          return;
        }
      }
    }
    onUpdateBlockText(block.id, nextVal, meta);
  }

  function handleBlockKeyDown(
    e: React.KeyboardEvent<HTMLTextAreaElement>,
    block: ThinkerBlock,
    index: number,
  ) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;

    if (e.key === 'Tab') {
      e.preventDefault();
      if (e.shiftKey) {
        if (block.depth > 0) onUpdateBlockDepth(block.id, (block.depth - 1) as BlockDepth);
      } else {
        if (block.depth < 2) onUpdateBlockDepth(block.id, (block.depth + 1) as BlockDepth);
      }
      return;
    }

    // Enter inserts a normal newline inside the atom; Cmd/Ctrl+Enter creates a new atom below.
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.altKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      const nextKind: BlockKind = block.kind === 'fact' ? 'fact' : 'claim';
      const newId = onInsertBlockBelow(block.id, nextKind, block.depth);
      setPendingFocusId(newId);
      return;
    }

    if (e.key === 'Backspace' && block.text === '' && blocks.length > 1) {
      e.preventDefault();
      if (block.depth > 0) {
        onUpdateBlockDepth(block.id, (block.depth - 1) as BlockDepth);
        return;
      }
      const neighbor = blocks[index - 1] ?? blocks[index + 1];
      onDeleteBlock(block.id);
      if (neighbor) setPendingFocusId(neighbor.id);
      return;
    }

    if (e.key === 'ArrowUp' && index > 0) {
      const el = e.currentTarget;
      if (el.selectionStart === 0 && el.selectionEnd === 0) {
        e.preventDefault();
        const prev = blocks[index - 1];
        const prevEl = blockRefs.current.get(prev.id);
        if (prevEl) {
          prevEl.focus();
          prevEl.setSelectionRange(prevEl.value.length, prevEl.value.length);
        }
      }
    }

    if (e.key === 'ArrowDown' && index < blocks.length - 1) {
      const el = e.currentTarget;
      if (el.selectionStart === el.value.length && el.selectionEnd === el.value.length) {
        e.preventDefault();
        const next = blocks[index + 1];
        const nextEl = blockRefs.current.get(next.id);
        if (nextEl) {
          nextEl.focus();
          nextEl.setSelectionRange(0, 0);
        }
      }
    }
  }

  const selectedCount = selectedFactIds.size;
  const inSelectionMode = selectedCount > 0;

  return (
    <div
      ref={canvasRef}
      data-thinker-canvas-editor="true"
      className="mx-auto w-full max-w-[760px] px-8 pb-32 pt-9 sm:px-10 sm:pt-12"
    >
      {/* Topic & Scope */}
      <div className="mb-8 space-y-2 border-b border-[var(--border)] pb-6">
        <AutoResizeTextarea
          textareaRef={(el) => {
            titleRef.current = el;
          }}
          dataField="title"
          value={title}
          onChange={onChangeTitle}
          onBlur={onSealHistory}
          maxLength={MAX_TITLE_CHARS}
          placeholder={t('titlePlaceholder')}
          className="text-2xl font-bold leading-snug tracking-tight sm:text-[28px]"
        />
        {title.length >= Math.floor(MAX_TITLE_CHARS * 0.85) && (
          <div className="text-right font-mono text-[10px] text-[var(--muted-foreground)]">
            {title.length}/{MAX_TITLE_CHARS}
          </div>
        )}
        <AutoResizeTextarea
          textareaRef={(el) => {
            subtitleRef.current = el;
          }}
          dataField="subtitle"
          value={subtitle}
          onChange={onChangeSubtitle}
          onBlur={onSealHistory}
          maxLength={MAX_SUBTITLE_CHARS}
          placeholder={t('subtitlePlaceholder')}
          className="text-sm leading-relaxed text-[var(--muted-foreground)]"
        />
        {subtitle.length >= Math.floor(MAX_SUBTITLE_CHARS * 0.85) && (
          <div className="text-right font-mono text-[10px] text-[var(--muted-foreground)]">
            {subtitle.length}/{MAX_SUBTITLE_CHARS}
          </div>
        )}
      </div>

      {/* Three-Atom Thinking Stream (Drag-and-Drop Reorder via @dnd-kit/react) */}
      <DragDropProvider
        onDragStart={() => {
          onSealHistory();
        }}
        onDragEnd={(event) => {
          if (event.canceled) return;
          const { source } = event.operation;
          if (!isSortable(source)) return;
          const { initialIndex, index: nextIndex } = source.sortable;
          if (
            typeof initialIndex === 'number' &&
            typeof nextIndex === 'number' &&
            initialIndex !== nextIndex
          ) {
            onReorderBlock(initialIndex, nextIndex);
          }
        }}
      >
        <div className="space-y-3">
          {blocks.map((block, index) => (
            <SortableAtomRow
              key={block.id}
              block={block}
              index={index}
              blocksLength={blocks.length}
              isFocused={focusedBlockId === block.id}
              isHighlighted={highlightedBlockIds.has(block.id)}
              isSelectedFact={block.kind === 'fact' && selectedFactIds.has(block.id)}
              inSelectionMode={inSelectionMode}
              wbCount={workbenchCountByBlock.get(block.id) ?? 0}
              kindOptions={kindOptions}
              registerRowRef={(el) => {
                if (el) rowRefs.current.set(block.id, el);
                else rowRefs.current.delete(block.id);
              }}
              registerTextareaRef={(el) => {
                if (el) blockRefs.current.set(block.id, el);
                else blockRefs.current.delete(block.id);
              }}
              onFocusBlock={() => onFocusBlock(block.id)}
              onToggleSelectFact={() => onToggleSelectFact(block.id)}
              onInspectBlock={() => setInspectBlock(block)}
              onSummonWorkbench={(preferredTab, autoRunIfEmpty) =>
                onSummonWorkbench(block.id, preferredTab, autoRunIfEmpty)
              }
              onUpdateBlockKind={(kind) => onUpdateBlockKind(block.id, kind)}
              onMoveBlock={(direction) => onMoveBlock(block.id, direction)}
              onUpdateBlockDepth={(depth) => onUpdateBlockDepth(block.id, depth)}
              onInsertBelow={() => {
                const newId = onInsertBlockBelow(
                  block.id,
                  block.kind === 'fact' ? 'fact' : 'claim',
                  block.depth,
                );
                setPendingFocusId(newId);
              }}
              onDelete={() => {
                const neighbor = blocks[index - 1] ?? blocks[index + 1];
                onDeleteBlock(block.id);
                if (neighbor) setPendingFocusId(neighbor.id);
              }}
              onSmartTextChange={(val, meta) => handleSmartTextChange(block, val, meta)}
              onKeyDown={(e) => handleBlockKeyDown(e, block, index)}
              onSealHistory={onSealHistory}
            />
          ))}
        </div>
      </DragDropProvider>

      {/* Quick Insert Bar for the 3 Universal Atoms */}
      <div className="mt-8 flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-4">
        {BLOCK_KINDS.map((kind) => (
          <Button
            key={kind}
            variant="outline"
            size="xs"
            className="text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            onClick={() => {
              const last = blocks[blocks.length - 1];
              if (!last) return;
              const defaultDepth: BlockDepth = kind === 'question' ? 0 : last.depth;
              const newId = onInsertBlockBelow(last.id, kind, defaultDepth);
              setPendingFocusId(newId);
            }}
          >
            {kindIcon(kind)}
            <span>+ {t(`kind_${kind}` as DictKey)}</span>
          </Button>
        ))}
      </div>

      {/* Floating Bottom-Up Fact Induction Bar (appears only when user checks facts) */}
      {selectedCount > 0 && (
        <div className="sticky bottom-5 z-20 mt-6 flex justify-center pointer-events-none">
          <div className="pointer-events-auto flex items-center gap-2.5 rounded-full border border-[var(--border)] bg-[var(--background)]/95 px-4 py-2 text-xs shadow-lg backdrop-blur-sm">
            <Layers className="h-3.5 w-3.5 text-[var(--foreground)]" />
            {selectedCount < 2 ? (
              <span className="text-[var(--muted-foreground)]">{t('induceBarSelectedOne')}</span>
            ) : (
              <>
                <span className="font-medium">
                  {t('induceBarReady')}{' '}
                  <span className="font-mono font-semibold">{selectedCount}</span>{' '}
                  {t('induceBarFactsUnit')}
                </span>
                <Button size="xs" onClick={() => onSummonInduction(true)}>
                  <Sparkles className="h-3 w-3" />
                  {t('induceActionBtn')} ({selectedCount})
                </Button>
              </>
            )}
            <button
              type="button"
              onClick={onClearSelectedFacts}
              title={t('clearSelection')}
              className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)] cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        </div>
      )}

      {/* Provenance & Rewrite Comparison Modal */}
      <Dialog
        open={Boolean(inspectBlock)}
        onClose={() => setInspectBlock(null)}
        title={t('inspectProvenance')}
        description={t('markAsDigestedHint')}
      >
        {inspectBlock?.aiSource && (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--muted-foreground)]">
                {t('originalAiText')}
              </div>
              <div className="rounded-lg border border-dashed border-[var(--border)] bg-[var(--muted)]/50 p-3 text-sm leading-relaxed text-[var(--muted-foreground)]">
                {inspectBlock.aiSource.originalText}
              </div>
            </div>
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--foreground)]">
                {t('currentHumanText')}
              </div>
              <div className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-3 text-sm leading-relaxed">
                {inspectBlock.text}
              </div>
            </div>
            {inspectBlock.aiSource.sources && inspectBlock.aiSource.sources.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--muted-foreground)]">
                  {t('sourcesVerified')}
                </div>
                <ul className="space-y-1 text-xs">
                  {inspectBlock.aiSource.sources.map((src, i) => {
                    const safeUrl = sanitizeHttpUrl(src.url);
                    return (
                      <li key={i}>
                        {safeUrl ? (
                          <a
                            href={safeUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="underline decoration-[var(--border)] underline-offset-2 hover:decoration-[var(--foreground)]"
                          >
                            {src.title || safeUrl}
                          </a>
                        ) : (
                          <span>{src.title || src.url}</span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        )}
      </Dialog>
    </div>
  );
}
