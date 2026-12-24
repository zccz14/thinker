import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  CircleDashed,
  Compass,
  Equal,
  ExternalLink,
  FileCheck2,
  GitBranch,
  GitFork,
  Globe,
  HelpCircle,
  IndentDecrease,
  IndentIncrease,
  Lightbulb,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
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

function AutoResizeTextarea({
  value,
  onChange,
  onKeyDown,
  onFocus,
  placeholder,
  maxLength,
  className,
  textareaRef,
}: {
  value: string;
  onChange: (val: string) => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onFocus?: () => void;
  placeholder?: string;
  maxLength?: number;
  className?: string;
  textareaRef?: (el: HTMLTextAreaElement | null) => void;
}) {
  const localRef = useRef<HTMLTextAreaElement | null>(null);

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
      rows={1}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
      onFocus={onFocus}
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
    case 'question':
      return <HelpCircle className="h-3 w-3" />;
    case 'hypothesis':
      return <Lightbulb className="h-3 w-3" />;
    case 'breakdown':
      return <GitFork className="h-3 w-3" />;
    case 'explanation':
      return <Equal className="h-3 w-3" />;
    case 'evidence':
      return <FileCheck2 className="h-3 w-3" />;
    case 'open':
      return <CircleDashed className="h-3 w-3" />;
  }
}

function kindBadgeStyle(kind: BlockKind): string {
  switch (kind) {
    case 'question':
      return 'bg-[var(--primary)] text-[var(--primary-foreground)] border-transparent';
    case 'hypothesis':
      return 'bg-[var(--secondary)] text-[var(--foreground)] border-[var(--border)] font-semibold';
    case 'breakdown':
      return 'bg-transparent text-[var(--foreground)] border-[var(--border)]';
    case 'explanation':
      return 'bg-transparent text-[var(--muted-foreground)] border-transparent';
    case 'evidence':
      return 'bg-[var(--secondary)]/80 text-[var(--foreground)] border-[var(--border)]';
    case 'open':
      return 'bg-transparent text-[var(--foreground)] border-dashed border-zinc-400 dark:border-zinc-500';
  }
}

export function EssayCanvas({
  title,
  subtitle,
  blocks,
  focusedBlockId,
  highlightedBlockIds,
  scrollTargetBlockId,
  workbenchCountByBlock,
  onChangeTitle,
  onChangeSubtitle,
  onFocusBlock,
  onUpdateBlockText,
  onUpdateBlockKind,
  onUpdateBlockDepth,
  onMoveBlock,
  onInsertBlockBelow,
  onDeleteBlock,
  onSummonWorkbench,
}: {
  title: string;
  subtitle: string;
  blocks: ThinkerBlock[];
  focusedBlockId: string | null;
  highlightedBlockIds: Set<string>;
  scrollTargetBlockId: string | null;
  workbenchCountByBlock: Map<string, number>;
  onChangeTitle: (val: string) => void;
  onChangeSubtitle: (val: string) => void;
  onFocusBlock: (blockId: string) => void;
  onUpdateBlockText: (blockId: string, text: string) => void;
  onUpdateBlockKind: (blockId: string, kind: BlockKind) => void;
  onUpdateBlockDepth: (blockId: string, depth: BlockDepth) => void;
  onMoveBlock: (blockId: string, direction: 'up' | 'down') => void;
  onInsertBlockBelow: (afterBlockId: string, kind?: BlockKind, depth?: BlockDepth) => string;
  onDeleteBlock: (blockId: string) => void;
  onSummonWorkbench: (
    blockId: string,
    preferredTab?: 'deduction' | 'research',
    autoRunIfEmpty?: boolean,
  ) => void;
}) {
  const { t } = useI18n();
  const blockRefs = useRef<Map<string, HTMLTextAreaElement>>(new Map());
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const [pendingFocusId, setPendingFocusId] = useState<string | null>(null);
  const [inspectBlock, setInspectBlock] = useState<ThinkerBlock | null>(null);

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

  useEffect(() => {
    if (!scrollTargetBlockId) return;
    const row = rowRefs.current.get(scrollTargetBlockId);
    if (row) row.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [scrollTargetBlockId]);

  const kindOptions = BLOCK_KINDS.map((k) => ({
    value: k,
    label: t(`kind_${k}` as DictKey),
  }));

  function handleSmartTextChange(block: ThinkerBlock, nextVal: string) {
    const triggers: Array<[string[], BlockKind]> = [
      [['? ', '？ '], 'question'],
      [['! ', '！ '], 'hypothesis'],
      [['/ '], 'breakdown'],
      [['= '], 'explanation'],
      [['@ '], 'evidence'],
      [['~ '], 'open'],
    ];
    for (const [prefixes, targetKind] of triggers) {
      for (const prefix of prefixes) {
        if (nextVal.startsWith(prefix)) {
          onUpdateBlockKind(block.id, targetKind);
          onUpdateBlockText(block.id, nextVal.slice(prefix.length));
          return;
        }
      }
    }
    onUpdateBlockText(block.id, nextVal);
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

    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      const nextKind: BlockKind =
        block.kind === 'question'
          ? 'hypothesis'
          : block.kind === 'hypothesis'
            ? 'explanation'
            : 'explanation';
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
      case 'hypothesis':
        return 'text-[16px] font-medium leading-[1.75]';
      case 'breakdown':
        return 'text-[15.5px] font-medium leading-[1.75] text-[var(--foreground)]/95';
      case 'evidence':
        return 'text-[15px] leading-[1.75] text-[var(--foreground)]/90';
      case 'open':
        return 'text-[15.5px] leading-[1.75] text-[var(--muted-foreground)]';
      case 'explanation':
      default:
        return 'text-[15.5px] leading-[1.8]';
    }
  }

  const depthMargin = (depth: BlockDepth) =>
    depth === 2 ? 'ml-8 sm:ml-12' : depth === 1 ? 'ml-4 sm:ml-6' : 'ml-0';

  return (
    <div className="mx-auto w-full max-w-[760px] px-5 pb-32 pt-9 sm:px-10 sm:pt-12">
      {/* Proof Topic & Boundary */}
      <div className="mb-8 space-y-2 border-b border-[var(--border)] pb-6">
        <AutoResizeTextarea
          value={title}
          onChange={onChangeTitle}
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
          value={subtitle}
          onChange={onChangeSubtitle}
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

      {/* Proof Steps Chain */}
      <div className="space-y-3">
        {blocks.map((block, index) => {
          const isFocused = focusedBlockId === block.id;
          const isHighlighted = highlightedBlockIds.has(block.id);
          const wbCount = workbenchCountByBlock.get(block.id) ?? 0;
          const isQuestionLike = block.kind === 'question' || block.kind === 'open';
          const isVerifiable =
            block.kind === 'hypothesis' ||
            block.kind === 'breakdown' ||
            block.kind === 'explanation';

          const provenanceRail =
            block.origin === 'ai_adopted'
              ? 'border-l-2 border-dashed border-zinc-500 dark:border-zinc-400 pl-3.5 bg-zinc-500/[0.04]'
              : block.origin === 'human_edited_ai'
                ? 'border-l-2 border-zinc-300 dark:border-zinc-700 pl-3.5'
                : block.kind === 'open'
                  ? 'rounded-lg border border-dashed border-zinc-300 dark:border-zinc-700 px-3.5 py-2.5'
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
                'group relative rounded-r-md py-1.5 transition-colors',
                depthMargin(block.depth),
                provenanceRail,
                isHighlighted && 'animate-block-highlight',
              )}
            >
              {/* Logical Component Tag + Visible Provenance + Node-Aware Quiet Controls */}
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
                    isFocused ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
                  )}
                >
                  {/* Node-Aware Primary Proof Action */}
                  {isQuestionLike && (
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
                      <span>{t('generateHypotheses')}</span>
                    </button>
                  )}
                  {isVerifiable && (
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
                      <span>{t('verifyEvidence')}</span>
                    </button>
                  )}
                  {!isQuestionLike && !isVerifiable && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onFocusBlock(block.id);
                        onSummonWorkbench(block.id);
                      }}
                      title={`${t('openWorkbench')} (⌘K)`}
                      className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)] cursor-pointer"
                    >
                      <Compass className="h-3 w-3" />
                      <span className="hidden font-mono text-[10px] sm:inline">⌘K</span>
                    </button>
                  )}

                  <div className="w-[78px]" onClick={(e) => e.stopPropagation()}>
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
                      const newId = onInsertBlockBelow(block.id, 'explanation', block.depth);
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

              {/* Plain Logical Statement Input */}
              <AutoResizeTextarea
                textareaRef={(el) => {
                  if (el) blockRefs.current.set(block.id, el);
                  else blockRefs.current.delete(block.id);
                }}
                value={block.text}
                onChange={(val) => handleSmartTextChange(block, val)}
                onKeyDown={(e) => handleBlockKeyDown(e, block, index)}
                onFocus={() => onFocusBlock(block.id)}
                maxLength={MAX_BLOCK_CHARS}
                placeholder={index === 0 ? t('blockPlaceholder') : ''}
                className={blockTypography(block.kind)}
              />

              {/* Grounded Citations attached to Evidence nodes */}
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

      {/* Quick Insert Bar for all 6 Logical Primitives */}
      <div className="mt-8 flex flex-wrap items-center gap-1.5 border-t border-[var(--border)] pt-4">
        {BLOCK_KINDS.map((kind) => (
          <Button
            key={kind}
            variant="outline"
            size="xs"
            className="text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            onClick={() => {
              const last = blocks[blocks.length - 1];
              if (!last) return;
              const defaultDepth: BlockDepth =
                kind === 'question' || kind === 'hypothesis' || kind === 'open' ? 0 : last.depth;
              const newId = onInsertBlockBelow(last.id, kind, defaultDepth);
              setPendingFocusId(newId);
            }}
          >
            {kindIcon(kind)}
            <span>+ {t(`kind_${kind}` as DictKey)}</span>
          </Button>
        ))}
      </div>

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
