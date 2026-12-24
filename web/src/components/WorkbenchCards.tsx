import React, { useState } from 'react';
import {
  ArrowDownToLine,
  BookOpenText,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
} from 'lucide-react';
import { useI18n, type DictKey } from '../lib/i18n';
import { sanitizeHttpUrl, type BlockKind, type Citation, type WorkbenchKind } from '../lib/markup';
import { Badge, Button, cn } from './ui/primitives';

export interface EvidenceCardData {
  verdict: 'supports' | 'challenges' | 'nuances';
  headline: string;
  dataPoint: string;
  analysis: string;
  adoptText?: string;
  sourceTitle: string;
  sourceUrl: string;
  sourceExcerpt?: string;
}

export interface ResearchPayload {
  queries: string[];
  searchModelUsed: string | null;
  searchWarning?: string;
  offlineAnalysis?: boolean;
  verdictSummary: string;
  confidence: 'high' | 'medium' | 'low';
  evidenceCards: EvidenceCardData[];
  blindSpots: string[];
  followUpQuestions: string[];
  candidateSnippet: string;
  rawSourcesCount: number;
}

export interface DeductionBranchData {
  id: string;
  axis?: string;
  title: string;
  hypothesis: string;
  reasoningChain: string[];
  assumptions: string[];
  blindSpot: string;
  falsificationTest: string;
  candidateSnippet: string;
}

export interface DeductionPayload {
  coreTension: string;
  framingNote: string;
  branches: DeductionBranchData[];
  missingVariables: string[];
}

export interface DialoguePayload {
  userMessage: string;
  reply: string;
  candidateSnippet: string | null;
  sharpQuestion: string;
}

export interface AuditIssue {
  blockId: string;
  section: string;
  severity: 'high' | 'medium' | 'low';
  issue: string;
  suggestion: string;
}

export interface StructureAuditPayload {
  overallSummary: string;
  thesisClarity: 'sharp' | 'mixed' | 'diffuse';
  argumentSplits: AuditIssue[];
  balanceIssues: AuditIssue[];
  unsupportedClaims: AuditIssue[];
  nextActions: string[];
}

export interface AdoptBatchItem {
  text: string;
  sources?: Citation[];
}

export function resolveEvidenceAdoptText(card: EvidenceCardData): string {
  if (card.adoptText && card.adoptText.trim()) return card.adoptText.trim();
  if (card.dataPoint && card.dataPoint.trim()) {
    return `${card.headline.trim()}（${card.dataPoint.trim()}）`;
  }
  return card.headline.trim();
}

export function resolveBranchAdoptText(branch: DeductionBranchData): string {
  if (branch.candidateSnippet && branch.candidateSnippet.trim()) {
    return branch.candidateSnippet.trim();
  }
  return branch.hypothesis.trim();
}

export function CollapsibleText({
  text,
  className,
  threshold = 220,
  expandLabel,
  collapseLabel,
}: {
  text: string;
  className?: string;
  threshold?: number;
  expandLabel: string;
  collapseLabel: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const cjkCount = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const visualLength = text.length + cjkCount;
  const needsClamp = visualLength > threshold || text.split('\n').length > 4;
  if (!needsClamp) {
    return <p className={className}>{text}</p>;
  }
  return (
    <div className="space-y-1">
      <p className={cn(className, !expanded && 'line-clamp-4')}>{text}</p>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer"
      >
        {expanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
        {expanded ? collapseLabel : expandLabel}
      </button>
    </div>
  );
}

export function HypothesisSelectCard({
  index,
  branch,
  selected,
  copied,
  onToggleSelect,
  onAdoptSingle,
  onCopy,
}: {
  index: number;
  branch: DeductionBranchData;
  selected: boolean;
  copied: boolean;
  onToggleSelect: () => void;
  onAdoptSingle: (text: string, targetKind: BlockKind) => void;
  onCopy: (text: string) => void;
}) {
  const { t } = useI18n();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const letter = String.fromCharCode(65 + (index % 26));
  const adoptText = resolveBranchAdoptText(branch);
  const hasDetails =
    branch.reasoningChain?.length > 0 ||
    branch.assumptions?.length > 0 ||
    Boolean(branch.blindSpot) ||
    Boolean(branch.falsificationTest);

  return (
    <div
      className={cn(
        'rounded-xl border bg-[var(--background)] p-3.5 space-y-2.5 text-xs transition-colors',
        selected
          ? 'border-[var(--foreground)] ring-1 ring-[var(--foreground)]'
          : 'border-[var(--border)] hover:border-zinc-400 dark:hover:border-zinc-600',
      )}
    >
      {/* Selectable Header */}
      <div
        role="checkbox"
        aria-checked={selected}
        tabIndex={0}
        onClick={onToggleSelect}
        onKeyDown={(e) => {
          if (e.key === ' ' || e.key === 'Enter') {
            e.preventDefault();
            onToggleSelect();
          }
        }}
        className="flex items-start gap-2.5 cursor-pointer select-none"
      >
        <span
          className={cn(
            'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors',
            selected
              ? 'border-[var(--foreground)] bg-[var(--foreground)] text-[var(--background)]'
              : 'border-zinc-400 bg-transparent dark:border-zinc-600',
          )}
        >
          {selected && <Check className="h-3 w-3 stroke-[2.5]" />}
        </span>

        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="font-semibold leading-snug">
              <span className="mr-1.5 inline-flex h-4 w-4 items-center justify-center rounded bg-[var(--secondary)] font-mono text-[10px]">
                {letter}
              </span>
              {branch.title}
            </span>
            {branch.axis && (
              <Badge variant="outline" className="text-[10px] font-normal">
                {branch.axis}
              </Badge>
            )}
          </div>
          <p className="leading-relaxed text-[var(--foreground)]">{adoptText}</p>
        </div>
      </div>

      {/* Expandable Deduction Details + Single Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-2">
        {hasDetails ? (
          <button
            type="button"
            onClick={() => setDetailsOpen((v) => !v)}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer"
          >
            {detailsOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            {detailsOpen ? t('hideDetails') : t('showDetails')}
          </button>
        ) : (
          <span />
        )}

        <div className="flex flex-wrap items-center gap-1">
          <Button
            size="xs"
            variant="secondary"
            onClick={() => onAdoptSingle(adoptText, 'hypothesis')}
          >
            <ArrowDownToLine className="h-3 w-3" />
            {t('adoptAsHypothesis')}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => onAdoptSingle(adoptText, 'breakdown')}
          >
            {t('adoptAsBreakdown')}
          </Button>
          <Button size="xs" variant="ghost" onClick={() => onCopy(adoptText)}>
            {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
          </Button>
        </div>
      </div>

      {detailsOpen && hasDetails && (
        <div className="space-y-2 rounded-lg bg-[var(--sidebar)] p-2.5">
          {branch.hypothesis && branch.hypothesis.trim() && branch.hypothesis.trim() !== adoptText && (
            <p className="leading-relaxed text-[var(--foreground)]/90">{branch.hypothesis}</p>
          )}
          {branch.reasoningChain?.length > 0 && (
            <div className="space-y-1">
              <div className="text-[10px] font-medium uppercase tracking-wider text-[var(--muted-foreground)]">
                {t('reasoningChain')}
              </div>
              <ol className="list-decimal space-y-0.5 pl-4 text-[var(--muted-foreground)] leading-relaxed">
                {branch.reasoningChain.map((step, i) => (
                  <li key={i}>{step}</li>
                ))}
              </ol>
            </div>
          )}
          {branch.assumptions?.length > 0 && (
            <div className="space-y-1">
              <div className="text-[10px] font-medium uppercase tracking-wider text-[var(--muted-foreground)]">
                {t('assumptions')}
              </div>
              <ul className="list-disc space-y-0.5 pl-4 text-[var(--muted-foreground)]">
                {branch.assumptions.map((a, i) => (
                  <li key={i}>{a}</li>
                ))}
              </ul>
            </div>
          )}
          {branch.blindSpot && (
            <div className="rounded bg-[var(--background)] px-2.5 py-1.5 leading-relaxed">
              <span className="font-medium">{t('blindSpot')}: </span>
              <span className="text-[var(--muted-foreground)]">{branch.blindSpot}</span>
            </div>
          )}
          {branch.falsificationTest && (
            <div className="rounded border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 leading-relaxed">
              <span className="font-medium">{t('falsificationTest')}: </span>
              <span className="text-[var(--muted-foreground)]">{branch.falsificationTest}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function EvidenceSelectCard({
  card,
  selected,
  copied,
  onToggleSelect,
  onAdoptSingle,
  onCopy,
}: {
  card: EvidenceCardData;
  selected: boolean;
  copied: boolean;
  onToggleSelect: () => void;
  onAdoptSingle: (text: string, workbenchKind: WorkbenchKind, sources: Citation[]) => void;
  onCopy: (text: string) => void;
}) {
  const { t } = useI18n();
  const [deepReadOpen, setDeepReadOpen] = useState(false);
  const adoptText = resolveEvidenceAdoptText(card);
  const citation: Citation = {
    title: card.sourceTitle,
    url: card.sourceUrl,
    snippet: card.dataPoint || card.sourceExcerpt?.slice(0, 180),
  };

  return (
    <div
      className={cn(
        'rounded-lg border bg-[var(--sidebar)] p-3 text-xs space-y-2 transition-colors',
        selected
          ? 'border-[var(--foreground)] ring-1 ring-[var(--foreground)] bg-[var(--background)]'
          : 'border-[var(--border)] hover:border-zinc-400 dark:hover:border-zinc-600',
      )}
    >
      {/* Selectable Evidence Summary */}
      <div
        role="checkbox"
        aria-checked={selected}
        tabIndex={0}
        onClick={onToggleSelect}
        onKeyDown={(e) => {
          if (e.key === ' ' || e.key === 'Enter') {
            e.preventDefault();
            onToggleSelect();
          }
        }}
        className="flex items-start gap-2.5 cursor-pointer select-none"
      >
        <span
          className={cn(
            'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors',
            selected
              ? 'border-[var(--foreground)] bg-[var(--foreground)] text-[var(--background)]'
              : 'border-zinc-400 bg-transparent dark:border-zinc-600',
          )}
        >
          {selected && <Check className="h-3 w-3 stroke-[2.5]" />}
        </span>

        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <Badge variant={card.verdict === 'challenges' ? 'destructive' : 'outline'}>
              {t(`verdict_${card.verdict}` as DictKey)}
            </Badge>
            {(() => {
              const safeUrl = sanitizeHttpUrl(card.sourceUrl);
              if (!safeUrl) {
                return (
                  <span className="inline-flex max-w-[180px] items-center gap-1 truncate text-[11px] text-[var(--muted-foreground)]">
                    <span className="truncate">{card.sourceTitle}</span>
                  </span>
                );
              }
              return (
                <a
                  href={safeUrl}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="inline-flex max-w-[180px] items-center gap-1 truncate text-[11px] text-[var(--muted-foreground)] underline decoration-[var(--border)] underline-offset-2 hover:text-[var(--foreground)]"
                >
                  <span className="truncate">{card.sourceTitle}</span>
                  <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                </a>
              );
            })()}
          </div>

          <div className="font-medium leading-snug text-[var(--foreground)]">{card.headline}</div>

          {card.dataPoint && (
            <div className="rounded bg-[var(--background)] px-2 py-1 font-mono text-[11px] text-[var(--foreground)]/90 border border-[var(--border)]/60">
              {card.dataPoint}
            </div>
          )}

          {!deepReadOpen && card.analysis && (
            <p className="line-clamp-2 leading-relaxed text-[var(--muted-foreground)]">
              {card.analysis}
            </p>
          )}
        </div>
      </div>

      {/* Deep Read Toggle & Single Adopt */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-2">
        <button
          type="button"
          onClick={() => setDeepReadOpen((v) => !v)}
          className={cn(
            'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors cursor-pointer',
            deepReadOpen
              ? 'bg-[var(--secondary)] text-[var(--foreground)]'
              : 'text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]',
          )}
        >
          <BookOpenText className="h-3 w-3" />
          {deepReadOpen ? t('hideDeepRead') : t('deepRead')}
        </button>

        <div className="flex items-center gap-1">
          <Button
            size="xs"
            variant="secondary"
            onClick={() => onAdoptSingle(adoptText, 'research', [citation])}
          >
            <ArrowDownToLine className="h-3 w-3" />
            {t('adoptThisEvidence')}
          </Button>
          <Button size="xs" variant="ghost" onClick={() => onCopy(adoptText)}>
            {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
          </Button>
        </div>
      </div>

      {/* Deep Read Panel: Full Analysis + Raw Source Excerpt + Ready-to-Adopt Wording + Link */}
      {deepReadOpen && (
        <div className="space-y-2.5 rounded-lg border border-[var(--border)] bg-[var(--background)] p-3">
          {card.analysis && (
            <div className="space-y-1">
              <div className="text-[10px] font-medium uppercase tracking-wider text-[var(--muted-foreground)]">
                {t('aiAnalysisLabel')}
              </div>
              <p className="leading-relaxed text-[var(--foreground)]">{card.analysis}</p>
            </div>
          )}

          {card.sourceExcerpt && (
            <div className="space-y-1">
              <div className="text-[10px] font-medium uppercase tracking-wider text-[var(--muted-foreground)]">
                {t('sourceExcerptLabel')}
              </div>
              <blockquote className="border-l-2 border-[var(--border)] pl-2.5 text-[11px] leading-relaxed text-[var(--muted-foreground)] whitespace-pre-wrap">
                {card.sourceExcerpt}
              </blockquote>
            </div>
          )}

          <div className="space-y-1">
            <div className="text-[10px] font-medium uppercase tracking-wider text-[var(--muted-foreground)]">
              {t('adoptableFormulation')}
            </div>
            <p className="rounded bg-[var(--muted)]/50 px-2.5 py-1.5 leading-relaxed text-[var(--foreground)]">
              {adoptText}
            </p>
          </div>

          {(() => {
            const safeUrl = sanitizeHttpUrl(card.sourceUrl);
            if (!safeUrl) return null;
            return (
              <div className="flex items-center justify-between pt-0.5">
                <a
                  href={safeUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] font-medium underline decoration-[var(--border)] underline-offset-2 hover:decoration-[var(--foreground)]"
                >
                  <span>{t('openOriginalSource')}</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
}
