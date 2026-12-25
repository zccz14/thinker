import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Check,
  Compass,
  ExternalLink,
  FileCheck2,
  GitBranch,
  Globe,
  HelpCircle,
  IndentDecrease,
  IndentIncrease,
  Layers,
  Lightbulb,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { FocusRestoreRequest } from '../lib/history';
import { useI18n, type DictKey } from '../lib/i18n';
import {
  BLOCK_KINDS,
  MAX_BLOCK_CHARS,
  MAX_SUBTITLE_CHARS,
  MAX_TITLE_CHARS,
  sanitizeHttpUrl,
  type BlockDepth,
  type BlockKind,
  type ThinkerBlock,
} from '../lib/markup';
import { Button, Dialog, Select, cn } from './ui/primitives';

export interface TextEditMeta {
  selectionStart: number;
  selectionEnd: number;
  isComposing: boolean;
}

function AutoResizeTextarea({
  value,
  onChange,
  onKeyDown,
  onFocus,
  onBlur,
  placeholder,
  maxLength,
  className,
  textareaRef,
  dataField,
  dataBlockId,
}: {
  value: string;
  onChange: (val: string, meta: TextEditMeta) => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  placeholder?: string;
  maxLength?: number;
  className?: string;
  textareaRef?: (el: HTMLTextAreaElement | null) => void;
  dataField?: 'title' | 'subtitle';
  dataBlockId?: string;
}) {
  const localRef = useRef<HTMLTextAreaElement | null>(null);
  const composingRef = useRef(false);

  const resize = () => {
    const el = localRef.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${Math.max(el.scrollHeight, 26)}px`;
  };

  useLayoutEffect(() => {
    resize();
  }, [value]);

  useEffect(() => {
    const el = localRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => resize());
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <textarea
      ref={(el) => {
        localRef.current = el;
        textareaRef?.(el);
      }}
      data-thinker-field={dataField}
      data-thinker-block-id={dataBlockId}
      rows={1}
      value={value}
      onCompositionStart={() => {
        composingRef.current = true;
      }}
      onCompositionEnd={() => {
        composingRef.current = false;
      }}
      onChange={(e) =>
        onChange(e.target.value, {
          selectionStart: e.target.selectionStart ?? e.target.value.length,
          selectionEnd: e.target.selectionEnd ?? e.target.value.length,
          isComposing: composingRef.current,
        })
      }
      onKeyDown={onKeyDown}
      onFocus={onFocus}
      onBlur={onBlur}
      placeholder={placeholder}
      maxLength={maxLength}
      className={cn(
        'w-full resize-none overflow-hidden bg-transparent outline-none placeholder:text-[var(--muted-foreground)]/60',
        className,
      )}
    />
  );
}

function kindIcon(kind: BlockKind) {
  switch (kind) {
    case 'fact':
      return <FileCheck2 className="h-3 w-3" />;
    case 'claim':
      return <Lightbulb className="h-3 w-3" />;
    case 'question':
      return <HelpCircle className="h-3 w-3" />;
  }
}

function kindBadgeStyle(kind: BlockKind): string {
  switch (kind) {
    case 'fact':
      return 'bg-[var(--secondary)] text-[var(--foreground)] border-[var(--border)]';
    case 'claim':
      return 'bg-transparent text-[var(--foreground)] border-zinc-400 dark:border-zinc-600 font-medium';
    case 'question':
      return 'bg-[var(--primary)] text-[var(--primary-foreground)] border-transparent';
  }
}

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

  function blockTypography(kind: BlockKind): string {
    switch (kind) {
      case 'question':
        return 'text-[17px] font-semibold leading-[1.7] tracking-[-0.01em]';
      case 'claim':
        return 'text-[16px] font-medium leading-[1.75]';
      case 'fact':
      default:
        return 'text-[15px] leading-[1.78] text-[var(--foreground)]/90';
    }
  }

  const depthMargin = (depth: BlockDepth) =>
    depth === 2 ? 'ml-8 sm:ml-12' : depth === 1 ? 'ml-4 sm:ml-6' : 'ml-0';

  const selectedCount = selectedFactIds.size;
  const inSelectionMode = selectedCount > 0;

  return (
    <div
      ref={canvasRef}
      data-thinker-canvas-editor="true"
      className="mx-auto w-full max-w-[760px] px-5 pb-32 pt-9 sm:px-10 sm:pt-12"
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

      {/* Three-Atom Thinking Stream */}
      <div className="space-y-3">
        {blocks.map((block, index) => {
          const isFocused = focusedBlockId === block.id;
          const isHighlighted = highlightedBlockIds.has(block.id);
          const isFact = block.kind === 'fact';
          const isSelectedFact = isFact && selectedFactIds.has(block.id);
          const wbCount = workbenchCountByBlock.get(block.id) ?? 0;

          const provenanceRail =
            block.origin === 'ai_adopted'
              ? 'border-l-2 border-dashed border-zinc-500 dark:border-zinc-400 pl-3.5 bg-zinc-500/[0.04]'
              : block.origin === 'human_edited_ai'
                ? 'border-l-2 border-zinc-300 dark:border-zinc-700 pl-3.5'
                : block.depth > 0
                  ? 'border-l border-[var(--border)] pl-3.5'
                  : 'pl-1';

          return (
            <div
              key={block.id}
              ref={(el) => {
                if (el) rowRefs.current.set(block.id, el);
                else rowRefs.current.delete(block.id);
              }}
              onClick={() => onFocusBlock(block.id)}
              className={cn(
                'group relative rounded-md py-1.5 pr-2 transition-colors',
                depthMargin(block.depth),
                provenanceRail,
                isSelectedFact &&
                  'bg-[var(--secondary)]/60 ring-1 ring-[var(--foreground)]/40 pl-3',
                isHighlighted && 'animate-block-highlight',
              )}
            >
              {/* Atom Tag + Fact Induction Checkbox + Provenance + Node-Aware Controls */}
              <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={cn(
                      'inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] leading-none',
                      kindBadgeStyle(block.kind),
                    )}
                  >
                    {kindIcon(block.kind)}
                    {t(`kind_${block.kind}` as DictKey)}
                  </span>

                  {isFact && (
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={isSelectedFact}
                      aria-label={t('selectFactForInduction')}
                      title={t('selectFactForInduction')}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleSelectFact(block.id);
                      }}
                      className={cn(
                        'inline-flex h-4 w-4 items-center justify-center rounded border transition-all cursor-pointer',
                        isSelectedFact
                          ? 'border-[var(--foreground)] bg-[var(--foreground)] text-[var(--background)] opacity-100'
                          : inSelectionMode || isFocused
                            ? 'border-zinc-400 bg-transparent opacity-100 hover:border-[var(--foreground)] dark:border-zinc-600'
                            : 'border-zinc-400 bg-transparent opacity-0 group-hover:opacity-100 hover:border-[var(--foreground)] dark:border-zinc-600',
                      )}
                    >
                      {isSelectedFact && <Check className="h-3 w-3 stroke-[2.5]" />}
                    </button>
                  )}

                  {block.origin === 'ai_adopted' && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setInspectBlock(block);
                      }}
                      title={t('inspectProvenance')}
                      className="inline-flex items-center gap-1 rounded border border-dashed border-zinc-400/80 px-1.5 py-0.5 text-[10px] font-medium text-[var(--muted-foreground)] transition-colors hover:border-[var(--foreground)] hover:text-[var(--foreground)] cursor-pointer"
                    >
                      <Sparkles className="h-2.5 w-2.5" />
                      {t('origin_ai_adopted')}
                    </button>
                  )}
                  {block.origin === 'human_edited_ai' && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setInspectBlock(block);
                      }}
                      title={t('inspectProvenance')}
                      className="inline-flex items-center gap-1 rounded border border-[var(--border)] px-1.5 py-0.5 text-[10px] text-[var(--muted-foreground)] transition-colors hover:border-[var(--foreground)] hover:text-[var(--foreground)] cursor-pointer"
                    >
                      <BookOpen className="h-2.5 w-2.5" />
                      {t('origin_human_edited_ai')}
                    </button>
                  )}

                  {wbCount > 0 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onFocusBlock(block.id);
                        onSummonWorkbench(block.id);
                      }}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)] cursor-pointer"
                    >
                      <Compass className="h-2.5 w-2.5" />
                      {wbCount}
                    </button>
                  )}
                </div>

                {/* Controls visible only on focus or deliberate hover */}
                <div
                  className={cn(
                    'flex items-center gap-0.5 transition-opacity',
                    isFocused || isSelectedFact ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
                  )}
                >
                  {block.kind === 'question' && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onFocusBlock(block.id);
                        onSummonWorkbench(block.id, 'deduction', true);
                      }}
                      title={`${t('runDeduce')} (⌘⇧D)`}
                      className="mr-0.5 inline-flex h-6 items-center gap-1 rounded border border-[var(--border)] bg-[var(--background)] px-2 text-[11px] font-medium text-[var(--foreground)] transition-colors hover:bg-[var(--primary)] hover:text-[var(--primary-foreground)] cursor-pointer"
                    >
                      <GitBranch className="h-3 w-3" />
                      <span>{t('generateClaims')}</span>
                    </button>
                  )}
                  {block.kind === 'claim' && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onFocusBlock(block.id);
                        onSummonWorkbench(block.id, 'research', true);
                      }}
                      title={`${t('runResearch')} (⌘⇧R)`}
                      className="mr-0.5 inline-flex h-6 items-center gap-1 rounded border border-[var(--border)] bg-[var(--background)] px-2 text-[11px] font-medium text-[var(--foreground)] transition-colors hover:bg-[var(--primary)] hover:text-[var(--primary-foreground)] cursor-pointer"
                    >
                      <Globe className="h-3 w-3" />
                      <span>{t('verifyClaim')}</span>
                    </button>
                  )}
                  {isFact && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleSelectFact(block.id);
                      }}
                      className={cn(
                        'mr-0.5 inline-flex h-6 items-center gap-1 rounded border px-2 text-[11px] font-medium transition-colors cursor-pointer',
                        isSelectedFact
                          ? 'border-[var(--foreground)] bg-[var(--primary)] text-[var(--primary-foreground)]'
                          : 'border-[var(--border)] bg-[var(--background)] text-[var(--foreground)] hover:bg-[var(--accent)]',
                      )}
                    >
                      <Layers className="h-3 w-3" />
                      <span>
                        {isSelectedFact
                          ? t('selectedFactForInduction')
                          : t('selectFactForInduction')}
                      </span>
                    </button>
                  )}

                  <div className="w-[70px]" onClick={(e) => e.stopPropagation()}>
                    <Select
                      value={block.kind}
                      onValueChange={(val) => onUpdateBlockKind(block.id, val as BlockKind)}
                      options={kindOptions}
                      className="[&_button]:h-6 [&_button]:px-2 [&_button]:text-[11px] [&_button]:border-transparent hover:[&_button]:border-[var(--border)]"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={index === 0}
                    onClick={(e) => {
                      e.stopPropagation();
                      onMoveBlock(block.id, 'up');
                    }}
                    title={t('moveUp')}
                    className="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)] disabled:opacity-30 cursor-pointer"
                  >
                    <ArrowUp className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    disabled={index === blocks.length - 1}
                    onClick={(e) => {
                      e.stopPropagation();
                      onMoveBlock(block.id, 'down');
                    }}
                    title={t('moveDown')}
                    className="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)] disabled:opacity-30 cursor-pointer"
                  >
                    <ArrowDown className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    disabled={block.depth === 0}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (block.depth > 0) onUpdateBlockDepth(block.id, (block.depth - 1) as BlockDepth);
                    }}
                    title={t('indentLess')}
                    className="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)] disabled:opacity-30 cursor-pointer"
                  >
                    <IndentDecrease className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    disabled={block.depth === 2}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (block.depth < 2) onUpdateBlockDepth(block.id, (block.depth + 1) as BlockDepth);
                    }}
                    title={t('indentMore')}
                    className="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)] disabled:opacity-30 cursor-pointer"
                  >
                    <IndentIncrease className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      const newId = onInsertBlockBelow(
                        block.id,
                        block.kind === 'fact' ? 'fact' : 'claim',
                        block.depth,
                      );
                      setPendingFocusId(newId);
                    }}
                    title={t('addBlockBelow')}
                    className="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)] cursor-pointer"
                  >
                    <Plus className="h-3 w-3" />
                  </button>
                  {blocks.length > 1 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        const neighbor = blocks[index - 1] ?? blocks[index + 1];
                        onDeleteBlock(block.id);
                        if (neighbor) setPendingFocusId(neighbor.id);
                      }}
                      title={t('deleteBlock')}
                      className="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--destructive)] cursor-pointer"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>

              {/* Plain Atom Input */}
              <AutoResizeTextarea
                textareaRef={(el) => {
                  if (el) blockRefs.current.set(block.id, el);
                  else blockRefs.current.delete(block.id);
                }}
                dataBlockId={block.id}
                value={block.text}
                onChange={(val, meta) => handleSmartTextChange(block, val, meta)}
                onKeyDown={(e) => handleBlockKeyDown(e, block, index)}
                onFocus={() => onFocusBlock(block.id)}
                onBlur={onSealHistory}
                maxLength={MAX_BLOCK_CHARS}
                placeholder={index === 0 ? t('blockPlaceholder') : ''}
                className={blockTypography(block.kind)}
              />

              {/* Grounded Citations attached to Fact nodes */}
              {block.aiSource?.sources && block.aiSource.sources.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {block.aiSource.sources.map((src, i) => {
                    const safeUrl = sanitizeHttpUrl(src.url);
                    if (!safeUrl) {
                      return (
                        <span
                          key={i}
                          className="inline-flex max-w-[260px] items-center gap-1 rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] text-[var(--muted-foreground)]"
                        >
                          <span className="truncate">{src.title || src.url}</span>
                        </span>
                      );
                    }
                    return (
                      <a
                        key={i}
                        href={safeUrl}
                        target="_blank"
                        rel="noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="inline-flex max-w-[260px] items-center gap-1 rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                      >
                        <span className="truncate">{src.title || safeUrl}</span>
                        <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                      </a>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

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
