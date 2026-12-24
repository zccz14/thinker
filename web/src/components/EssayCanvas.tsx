import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Compass,
  HelpCircle,
  Lightbulb,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useI18n, type DictKey } from '../lib/i18n';
import type { BlockKind, ThinkerBlock } from '../lib/markup';
import { Button, Dialog, Select, cn } from './ui/primitives';

const BLOCK_KINDS: BlockKind[] = [
  'paragraph',
  'hypothesis',
  'question',
  'h2',
  'h3',
  'quote',
  'list_item',
  'h1',
];

function AutoResizeTextarea({
  value,
  onChange,
  onKeyDown,
  onFocus,
  placeholder,
  className,
  textareaRef,
}: {
  value: string;
  onChange: (val: string) => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onFocus?: () => void;
  placeholder?: string;
  className?: string;
  textareaRef?: (el: HTMLTextAreaElement | null) => void;
}) {
  const localRef = useRef<HTMLTextAreaElement | null>(null);

  const resize = () => {
    const el = localRef.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${Math.max(el.scrollHeight, 28)}px`;
  };

  useLayoutEffect(() => {
    resize();
  }, [value]);

  useEffect(() => {
    const el = localRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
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
      className={cn(
        'w-full resize-none overflow-hidden bg-transparent outline-none placeholder:text-[var(--muted-foreground)]/60',
        className,
      )}
    />
  );
}

export function EssayCanvas({
  title,
  subtitle,
  blocks,
  focusedBlockId,
  highlightedBlockId,
  workbenchCountByBlock,
  onChangeTitle,
  onChangeSubtitle,
  onFocusBlock,
  onUpdateBlockText,
  onUpdateBlockKind,
  onInsertBlockBelow,
  onDeleteBlock,
  onSummonWorkbench,
}: {
  title: string;
  subtitle: string;
  blocks: ThinkerBlock[];
  focusedBlockId: string | null;
  highlightedBlockId: string | null;
  workbenchCountByBlock: Map<string, number>;
  onChangeTitle: (val: string) => void;
  onChangeSubtitle: (val: string) => void;
  onFocusBlock: (blockId: string) => void;
  onUpdateBlockText: (blockId: string, text: string) => void;
  onUpdateBlockKind: (blockId: string, kind: BlockKind) => void;
  onInsertBlockBelow: (afterBlockId: string, kind?: BlockKind) => string;
  onDeleteBlock: (blockId: string) => void;
  onSummonWorkbench: (blockId: string) => void;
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
    if (!highlightedBlockId) return;
    const row = rowRefs.current.get(highlightedBlockId);
    if (row) {
      row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [highlightedBlockId]);

  const kindOptions = BLOCK_KINDS.map((k) => ({
    value: k,
    label: t(`kind_${k}` as DictKey),
  }));

  function handleSmartTextChange(block: ThinkerBlock, nextVal: string) {
    // Markdown-like quick prefix shortcuts at start of an empty/fresh block
    if (block.kind === 'paragraph') {
      if (nextVal.startsWith('# ')) {
        onUpdateBlockKind(block.id, 'h1');
        onUpdateBlockText(block.id, nextVal.slice(2));
        return;
      }
      if (nextVal.startsWith('## ')) {
        onUpdateBlockKind(block.id, 'h2');
        onUpdateBlockText(block.id, nextVal.slice(3));
        return;
      }
      if (nextVal.startsWith('### ')) {
        onUpdateBlockKind(block.id, 'h3');
        onUpdateBlockText(block.id, nextVal.slice(4));
        return;
      }
      if (nextVal.startsWith('> ')) {
        onUpdateBlockKind(block.id, 'quote');
        onUpdateBlockText(block.id, nextVal.slice(2));
        return;
      }
      if (nextVal.startsWith('- ')) {
        onUpdateBlockKind(block.id, 'list_item');
        onUpdateBlockText(block.id, nextVal.slice(2));
        return;
      }
      if (nextVal.startsWith('? ') || nextVal.startsWith('？ ')) {
        onUpdateBlockKind(block.id, 'question');
        onUpdateBlockText(block.id, nextVal.slice(2));
        return;
      }
      if (nextVal.startsWith('! ') || nextVal.startsWith('！ ')) {
        onUpdateBlockKind(block.id, 'hypothesis');
        onUpdateBlockText(block.id, nextVal.slice(2));
        return;
      }
    }
    onUpdateBlockText(block.id, nextVal);
  }

  function handleBlockKeyDown(
    e: React.KeyboardEvent<HTMLTextAreaElement>,
    block: ThinkerBlock,
    index: number,
  ) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      const nextKind: BlockKind = block.kind === 'list_item' ? 'list_item' : 'paragraph';
      const newId = onInsertBlockBelow(block.id, nextKind);
      setPendingFocusId(newId);
      return;
    }

    if (e.key === 'Backspace' && block.text === '' && blocks.length > 1) {
      e.preventDefault();
      if (block.kind !== 'paragraph') {
        onUpdateBlockKind(block.id, 'paragraph');
        return;
      }
      const prev = blocks[index - 1];
      onDeleteBlock(block.id);
      if (prev) setPendingFocusId(prev.id);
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
      case 'h1':
        return 'text-2xl font-bold tracking-tight leading-snug pt-3 pb-1';
      case 'h2':
        return 'text-xl font-semibold tracking-tight leading-snug pt-4 pb-0.5';
      case 'h3':
        return 'text-base font-semibold leading-snug pt-2';
      case 'hypothesis':
        return 'text-[16px] font-medium leading-[1.8] tracking-[-0.005em]';
      case 'question':
        return 'text-[16px] italic leading-[1.8] text-[var(--foreground)]/90';
      case 'quote':
        return 'text-[15.5px] leading-[1.8] text-[var(--muted-foreground)] pl-3 border-l-2 border-[var(--border)]';
      case 'list_item':
        return 'text-[16px] leading-[1.8]';
      case 'paragraph':
      default:
        return 'text-[16.5px] leading-[1.85]';
    }
  }

  return (
    <div className="mx-auto w-full max-w-[740px] px-5 pb-32 pt-10 sm:px-10 sm:pt-14">
      {/* Essay Title & Subtitle */}
      <div className="mb-9 space-y-2.5">
        <AutoResizeTextarea
          value={title}
          onChange={onChangeTitle}
          placeholder={t('titlePlaceholder')}
          className="font-serif-editorial text-3xl font-bold leading-tight tracking-tight sm:text-[34px]"
        />
        <AutoResizeTextarea
          value={subtitle}
          onChange={onChangeSubtitle}
          placeholder={t('subtitlePlaceholder')}
          className="text-sm leading-relaxed text-[var(--muted-foreground)] sm:text-[15px]"
        />
      </div>

      {/* Continuous Single-Column Structured Markup Blocks */}
      <div className="space-y-3">
        {blocks.map((block, index) => {
          const isFocused = focusedBlockId === block.id;
          const isHighlighted = highlightedBlockId === block.id;
          const wbCount = workbenchCountByBlock.get(block.id) ?? 0;

          // Subtle, always-visible provenance rail (Soul #4):
          // - human: completely clean ink on paper
          // - ai_adopted: crisp dashed monochrome rail reminding author it's undigested AI
          // - human_edited_ai: faint solid muted hairline indicating rewritten & feeding style profile
          const provenanceRail =
            block.origin === 'ai_adopted'
              ? 'border-l-2 border-dashed border-zinc-500 dark:border-zinc-400 pl-4 bg-zinc-500/[0.04]'
              : block.origin === 'human_edited_ai'
                ? 'border-l-2 border-zinc-300 dark:border-zinc-700 pl-4'
                : 'pl-[18px]';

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
                provenanceRail,
                isHighlighted && 'animate-block-highlight',
              )}
            >
              {/* Quiet inline metadata row for special block kinds & provenance */}
              <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {block.kind === 'hypothesis' && (
                    <span className="inline-flex items-center gap-1 rounded bg-[var(--secondary)] px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-[var(--foreground)]">
                      <Lightbulb className="h-2.5 w-2.5" />
                      {t('kind_hypothesis')}
                    </span>
                  )}
                  {block.kind === 'question' && (
                    <span className="inline-flex items-center gap-1 rounded bg-[var(--secondary)] px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-[var(--foreground)]">
                      <HelpCircle className="h-2.5 w-2.5" />
                      {t('kind_question')}
                    </span>
                  )}

                  {/* Always subtly visible human/AI boundary marker */}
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
                      className="inline-flex items-center gap-1 rounded border border-[var(--border)] px-1.5 py-0.5 text-[10px] text-[var(--muted-foreground)]/90 transition-colors hover:border-[var(--foreground)] hover:text-[var(--foreground)] cursor-pointer"
                    >
                      <BookOpen className="h-2.5 w-2.5" />
                      {t('origin_human_edited_ai')}
                    </button>
                  )}

                  {/* Existing workbench findings badge (passive, zero nagging) */}
                  {wbCount > 0 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onFocusBlock(block.id);
                        onSummonWorkbench(block.id);
                      }}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-mono text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)] cursor-pointer"
                    >
                      <Compass className="h-2.5 w-2.5" />
                      {wbCount}
                    </button>
                  )}
                </div>

                {/* Explicit controls visible ONLY on active focus or deliberate hover */}
                <div
                  className={cn(
                    'flex items-center gap-1 transition-opacity',
                    isFocused ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
                  )}
                >
                  <div className="w-[86px]" onClick={(e) => e.stopPropagation()}>
                    <Select
                      value={block.kind}
                      onValueChange={(val) => onUpdateBlockKind(block.id, val as BlockKind)}
                      options={kindOptions}
                      className="[&_button]:h-6 [&_button]:px-2 [&_button]:text-[11px] [&_button]:border-transparent hover:[&_button]:border-[var(--border)]"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onFocusBlock(block.id);
                      onSummonWorkbench(block.id);
                    }}
                    title={`${t('openWorkbench')} (⌘K)`}
                    className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)] cursor-pointer"
                  >
                    <Compass className="h-3 w-3" />
                    <span className="hidden font-mono text-[10px] sm:inline">⌘K</span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      const newId = onInsertBlockBelow(block.id, 'paragraph');
                      setPendingFocusId(newId);
                    }}
                    title={t('addBlockBelow')}
                    className="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)] cursor-pointer"
                  >
                    <Plus className="h-3 w-3" />
                  </button>
                  {blocks.length > 1 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteBlock(block.id);
                      }}
                      title={t('deleteBlock')}
                      className="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--destructive)] cursor-pointer"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>

              {/* Block Text Input */}
              <div className="flex items-start gap-2">
                {block.kind === 'list_item' && (
                  <span className="mt-2.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--foreground)]/70" />
                )}
                <AutoResizeTextarea
                  textareaRef={(el) => {
                    if (el) blockRefs.current.set(block.id, el);
                    else blockRefs.current.delete(block.id);
                  }}
                  value={block.text}
                  onChange={(val) => handleSmartTextChange(block, val)}
                  onKeyDown={(e) => handleBlockKeyDown(e, block, index)}
                  onFocus={() => onFocusBlock(block.id)}
                  placeholder={index === 0 ? t('blockPlaceholder') : ''}
                  className={blockTypography(block.kind)}
                />
              </div>
            </div>
          );
        })}
      </div>

      {/* Quiet bottom append affordance */}
      <div className="mt-6 pl-4">
        <Button
          variant="ghost"
          size="sm"
          className="text-xs text-[var(--muted-foreground)]"
          onClick={() => {
            const last = blocks[blocks.length - 1];
            if (last) {
              const newId = onInsertBlockBelow(last.id, 'paragraph');
              setPendingFocusId(newId);
            }
          }}
        >
          <Plus className="h-3.5 w-3.5" />
          {t('addBlockBelow')}
        </Button>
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
                  {inspectBlock.aiSource.sources.map((src, i) => (
                    <li key={i}>
                      <a
                        href={src.url}
                        target="_blank"
                        rel="noreferrer"
                        className="underline decoration-[var(--border)] underline-offset-2 hover:decoration-[var(--foreground)]"
                      >
                        {src.title || src.url}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </Dialog>
    </div>
  );
}
