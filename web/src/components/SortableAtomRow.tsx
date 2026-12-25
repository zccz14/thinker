import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { useSortable } from '@dnd-kit/react/sortable';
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
  GripVertical,
  HelpCircle,
  IndentDecrease,
  IndentIncrease,
  Layers,
  Lightbulb,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useI18n, type DictKey } from '../lib/i18n';
import {
  MAX_BLOCK_CHARS,
  sanitizeHttpUrl,
  type BlockDepth,
  type BlockKind,
  type ThinkerBlock,
} from '../lib/markup';
import { Select, cn } from './ui/primitives';

export interface TextEditMeta {
  selectionStart: number;
  selectionEnd: number;
  isComposing: boolean;
}

export function AutoResizeTextarea({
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

export function kindIcon(kind: BlockKind) {
  switch (kind) {
    case 'fact':
      return <FileCheck2 className="h-3 w-3" />;
    case 'claim':
      return <Lightbulb className="h-3 w-3" />;
    case 'question':
      return <HelpCircle className="h-3 w-3" />;
  }
}

export function kindBadgeStyle(kind: BlockKind): string {
  switch (kind) {
    case 'fact':
      return 'bg-[var(--secondary)] text-[var(--foreground)] border-[var(--border)]';
    case 'claim':
      return 'bg-transparent text-[var(--foreground)] border-zinc-400 dark:border-zinc-600 font-medium';
    case 'question':
      return 'bg-[var(--primary)] text-[var(--primary-foreground)] border-transparent';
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

function depthMargin(depth: BlockDepth): string {
  return depth === 2 ? 'ml-8 sm:ml-12' : depth === 1 ? 'ml-4 sm:ml-6' : 'ml-0';
}

export function SortableAtomRow({
  block,
  index,
  blocksLength,
  isFocused,
  isHighlighted,
  isSelectedFact,
  inSelectionMode,
  wbCount,
  kindOptions,
  registerRowRef,
  registerTextareaRef,
  onFocusBlock,
  onToggleSelectFact,
  onInspectBlock,
  onSummonWorkbench,
  onUpdateBlockKind,
  onMoveBlock,
  onUpdateBlockDepth,
  onInsertBelow,
  onDelete,
  onSmartTextChange,
  onKeyDown,
  onSealHistory,
}: {
  block: ThinkerBlock;
  index: number;
  blocksLength: number;
  isFocused: boolean;
  isHighlighted: boolean;
  isSelectedFact: boolean;
  inSelectionMode: boolean;
  wbCount: number;
  kindOptions: Array<{ value: BlockKind; label: string }>;
  registerRowRef: (el: HTMLDivElement | null) => void;
  registerTextareaRef: (el: HTMLTextAreaElement | null) => void;
  onFocusBlock: () => void;
  onToggleSelectFact: () => void;
  onInspectBlock: () => void;
  onSummonWorkbench: (preferredTab?: 'deduction' | 'research', autoRunIfEmpty?: boolean) => void;
  onUpdateBlockKind: (kind: BlockKind) => void;
  onMoveBlock: (direction: 'up' | 'down') => void;
  onUpdateBlockDepth: (depth: BlockDepth) => void;
  onInsertBelow: () => void;
  onDelete: () => void;
  onSmartTextChange: (val: string, meta: TextEditMeta) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onSealHistory: () => void;
}) {
  const { t } = useI18n();
  const canDrag = blocksLength > 1;
  const { ref: sortableRef, handleRef, isDragging, isDragSource } = useSortable({
    id: block.id,
    index,
    disabled: !canDrag,
  });

  const isFact = block.kind === 'fact';
  const activeDrag = isDragging || isDragSource;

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
      ref={(el) => {
        sortableRef(el);
        registerRowRef(el);
      }}
      data-thinker-row-id={block.id}
      onClick={onFocusBlock}
      className={cn(
        'group relative rounded-md py-1.5 pr-2 transition-colors',
        depthMargin(block.depth),
        provenanceRail,
        isSelectedFact && 'bg-[var(--secondary)]/60 ring-1 ring-[var(--foreground)]/40 pl-3',
        activeDrag && 'z-30 bg-[var(--background)] shadow-md ring-1 ring-[var(--foreground)]/25',
        isHighlighted && 'animate-block-highlight',
      )}
    >
      {/* Left-Gutter Drag Handle (does not shift vertical badge/text alignment) */}
      {canDrag && (
        <button
          ref={handleRef}
          type="button"
          data-thinker-drag-handle={block.id}
          aria-label={t('dragToReorder')}
          title={t('dragToReorder')}
          onClick={(e) => e.stopPropagation()}
          className={cn(
            'absolute -left-6 top-1.5 inline-flex h-5 w-5 items-center justify-center rounded text-[var(--muted-foreground)] transition-opacity hover:bg-[var(--accent)] hover:text-[var(--foreground)] touch-none cursor-grab active:cursor-grabbing',
            activeDrag
              ? 'opacity-100 text-[var(--foreground)]'
              : isFocused
                ? 'opacity-65 hover:opacity-100'
                : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
          )}
        >
          <GripVertical className="h-3.5 w-3.5" />
        </button>
      )}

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
                onToggleSelectFact();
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
                onInspectBlock();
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
                onInspectBlock();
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
                onFocusBlock();
                onSummonWorkbench();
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
                onFocusBlock();
                onSummonWorkbench('deduction', true);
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
                onFocusBlock();
                onSummonWorkbench('research', true);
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
                onToggleSelectFact();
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
                {isSelectedFact ? t('selectedFactForInduction') : t('selectFactForInduction')}
              </span>
            </button>
          )}

          <div className="w-[70px]" onClick={(e) => e.stopPropagation()}>
            <Select
              value={block.kind}
              onValueChange={(val) => onUpdateBlockKind(val as BlockKind)}
              options={kindOptions}
              className="[&_button]:h-6 [&_button]:px-2 [&_button]:text-[11px] [&_button]:border-transparent hover:[&_button]:border-[var(--border)]"
            />
          </div>
          <button
            type="button"
            disabled={index === 0}
            onClick={(e) => {
              e.stopPropagation();
              onMoveBlock('up');
            }}
            title={t('moveUp')}
            className="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)] disabled:opacity-30 cursor-pointer"
          >
            <ArrowUp className="h-3 w-3" />
          </button>
          <button
            type="button"
            disabled={index === blocksLength - 1}
            onClick={(e) => {
              e.stopPropagation();
              onMoveBlock('down');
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
              if (block.depth > 0) onUpdateBlockDepth((block.depth - 1) as BlockDepth);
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
              if (block.depth < 2) onUpdateBlockDepth((block.depth + 1) as BlockDepth);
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
              onInsertBelow();
            }}
            title={t('addBlockBelow')}
            className="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)] cursor-pointer"
          >
            <Plus className="h-3 w-3" />
          </button>
          {blocksLength > 1 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDelete();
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
        textareaRef={registerTextareaRef}
        dataBlockId={block.id}
        value={block.text}
        onChange={onSmartTextChange}
        onKeyDown={onKeyDown}
        onFocus={onFocusBlock}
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
}
