import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  Check,
  ChevronDown,
  ChevronUp,
  CircleDashed,
  Copy,
  ExternalLink,
  GitBranch,
  Globe,
  Loader2,
  MessageSquare,
  Scale,
  Send,
  X,
} from 'lucide-react';
import type { WorkbenchEntryRecord } from '../lib/api';
import { formatCostUsd, formatShortTime } from '../lib/format';
import { useI18n, type DictKey } from '../lib/i18n';
import {
  BLOCK_KINDS,
  type BlockKind,
  type Citation,
  type DocumentStats,
  type ThinkerBlock,
  type WorkbenchKind,
} from '../lib/markup';
import { Badge, Button, Textarea, cn } from './ui/primitives';

export type WorkbenchTab = 'research' | 'deduction' | 'dialogue' | 'audit';

interface EvidenceCard {
  verdict: 'supports' | 'challenges' | 'nuances';
  headline: string;
  dataPoint: string;
  analysis: string;
  sourceTitle: string;
  sourceUrl: string;
}

interface ResearchPayload {
  queries: string[];
  searchModelUsed: string | null;
  searchWarning?: string;
  verdictSummary: string;
  confidence: 'high' | 'medium' | 'low';
  evidenceCards: EvidenceCard[];
  blindSpots: string[];
  followUpQuestions: string[];
  candidateSnippet: string;
  rawSourcesCount: number;
}

interface DeductionBranch {
  id: string;
  title: string;
  hypothesis: string;
  reasoningChain: string[];
  assumptions: string[];
  blindSpot: string;
  falsificationTest: string;
  candidateSnippet: string;
}

interface DeductionPayload {
  coreTension: string;
  framingNote: string;
  branches: DeductionBranch[];
  missingVariables: string[];
}

interface DialoguePayload {
  userMessage: string;
  reply: string;
  candidateSnippet: string | null;
  sharpQuestion: string;
}

interface AuditIssue {
  blockId: string;
  section: string;
  severity: 'high' | 'medium' | 'low';
  issue: string;
  suggestion: string;
}

interface StructureAuditPayload {
  overallSummary: string;
  thesisClarity: 'sharp' | 'mixed' | 'diffuse';
  argumentSplits: AuditIssue[];
  balanceIssues: AuditIssue[];
  unsupportedClaims: AuditIssue[];
  nextActions: string[];
}

function CollapsibleText({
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

export function WorkbenchDrawer({
  open,
  activeTab,
  onChangeTab,
  onClose,
  anchoredBlock,
  stats,
  entries,
  busyKind,
  activeModel,
  onRunResearch,
  onRunDeduce,
  onRunDialogue,
  onRunAudit,
  onAdoptSnippet,
  onSaveAsOpen,
  onJumpToBlock,
}: {
  open: boolean;
  activeTab: WorkbenchTab;
  onChangeTab: (tab: WorkbenchTab) => void;
  onClose: () => void;
  anchoredBlock: ThinkerBlock | null;
  stats: DocumentStats;
  entries: WorkbenchEntryRecord[];
  busyKind: WorkbenchTab | null;
  activeModel: string;
  onRunResearch: (userFocus: string) => void;
  onRunDeduce: (userPrompt: string) => void;
  onRunDialogue: (
    message: string,
    history: Array<{ role: 'user' | 'assistant'; content: string }>,
  ) => void;
  onRunAudit: () => void;
  onAdoptSnippet: (
    text: string,
    workbenchKind: WorkbenchKind,
    targetKind: BlockKind,
    sources?: Citation[],
  ) => void;
  onSaveAsOpen: (text: string) => void;
  onJumpToBlock: (blockId: string) => void;
}) {
  const { lang, t } = useI18n();
  const [researchFocus, setResearchFocus] = useState('');
  const [deducePrompt, setDeducePrompt] = useState('');
  const [dialogueInput, setDialogueInput] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedBranches, setExpandedBranches] = useState<Record<string, boolean>>({});

  const blockEntries = useMemo(() => {
    if (!anchoredBlock) return [];
    return entries.filter((e) => e.blockId === anchoredBlock.id);
  }, [entries, anchoredBlock]);

  const researchEntries = useMemo(
    () => blockEntries.filter((e) => e.kind === 'research'),
    [blockEntries],
  );
  const deductionEntries = useMemo(
    () => blockEntries.filter((e) => e.kind === 'deduction'),
    [blockEntries],
  );
  const dialogueEntries = useMemo(
    () => [...blockEntries.filter((e) => e.kind === 'dialogue')].reverse(),
    [blockEntries],
  );
  const auditEntries = useMemo(
    () => entries.filter((e) => e.kind === 'audit'),
    [entries],
  );

  if (!open) return null;

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1600);
    } catch {
      // ignore
    }
  };

  const handleSendDialogue = () => {
    const trimmed = dialogueInput.trim();
    if (!trimmed || busyKind) return;
    const history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    for (const item of dialogueEntries) {
      const p = item.payload as DialoguePayload;
      if (p?.userMessage) history.push({ role: 'user', content: p.userMessage });
      if (p?.reply) history.push({ role: 'assistant', content: p.reply });
    }
    onRunDialogue(trimmed, history);
    setDialogueInput('');
  };

  const tabs: Array<{ id: WorkbenchTab; label: string; icon: React.ReactNode }> = [
    { id: 'research', label: t('tabResearch'), icon: <Globe className="h-3.5 w-3.5" /> },
    { id: 'deduction', label: t('tabDeduce'), icon: <GitBranch className="h-3.5 w-3.5" /> },
    { id: 'dialogue', label: t('tabDialogue'), icon: <MessageSquare className="h-3.5 w-3.5" /> },
    { id: 'audit', label: t('tabAudit'), icon: <Scale className="h-3.5 w-3.5" /> },
  ];

  const renderIssueGroup = (title: string, issues: AuditIssue[]) => (
    <div className="space-y-2">
      <div className="text-xs font-semibold tracking-tight">{title}</div>
      {issues.length === 0 ? (
        <div className="rounded-lg border border-[var(--border)] px-3 py-2 text-xs text-[var(--muted-foreground)]">
          {t('noIssuesFound')}
        </div>
      ) : (
        <div className="space-y-2">
          {issues.map((item, idx) => (
            <div
              key={idx}
              className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-3 text-xs space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium truncate">{item.section || item.blockId || '—'}</span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <Badge variant={item.severity === 'high' ? 'destructive' : 'outline'}>
                    {item.severity}
                  </Badge>
                  {item.blockId && (
                    <button
                      type="button"
                      onClick={() => onJumpToBlock(item.blockId)}
                      className="rounded px-1.5 py-0.5 text-[11px] underline decoration-[var(--border)] underline-offset-2 hover:bg-[var(--accent)] cursor-pointer"
                    >
                      {t('jumpToBlock')}
                    </button>
                  )}
                </div>
              </div>
              <p className="leading-relaxed text-[var(--foreground)]">{item.issue}</p>
              {item.suggestion && (
                <p className="leading-relaxed text-[var(--muted-foreground)]">{item.suggestion}</p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <aside className="fixed inset-y-0 right-0 z-30 flex w-full flex-col border-l border-[var(--border)] bg-[var(--sidebar)] shadow-xl sm:w-[440px] lg:static lg:z-10 lg:w-[430px] lg:shrink-0 lg:shadow-none">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-3">
        <div className="flex items-center gap-1 overflow-x-auto">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => onChangeTab(tab.id)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap',
                activeTab === tab.id
                  ? 'bg-[var(--primary)] text-[var(--primary-foreground)]'
                  : 'text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]',
              )}
            >
              {tab.icon}
              {tab.label}
            </button>
          ))}
        </div>
        <Button variant="ghost" size="icon" onClick={onClose} title={`${t('closeWorkbench')} (Esc)`}>
          <X className="h-4 w-4" />
        </Button>
      </div>

      {/* Anchored Node Strip */}
      {activeTab !== 'audit' && (
        <div className="border-b border-[var(--border)] bg-[var(--background)]/70 px-4 py-2.5">
          <div className="flex items-center justify-between text-[10px] font-medium uppercase tracking-wider text-[var(--muted-foreground)]">
            <span>
              {t('anchoredBlock')}
              {anchoredBlock ? ` · ${t(`kind_${anchoredBlock.kind}` as DictKey)}` : ''}
            </span>
            {activeModel && <span className="font-mono lowercase">{activeModel}</span>}
          </div>
          {anchoredBlock && anchoredBlock.text.trim() ? (
            <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[var(--foreground)]">
              {anchoredBlock.text}
            </p>
          ) : (
            <p className="mt-1 text-xs text-[var(--muted-foreground)]">{t('selectBlockFirst')}</p>
          )}
        </div>
      )}

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {/* RESEARCH TAB */}
        {activeTab === 'research' && (
          <>
            <div className="space-y-2">
              <Textarea
                value={researchFocus}
                onChange={(e) => setResearchFocus(e.target.value)}
                placeholder={t('researchFocusPlaceholder')}
                className="min-h-[64px] bg-[var(--background)] text-xs"
              />
              <Button
                className="w-full"
                size="sm"
                disabled={!anchoredBlock?.text.trim() || busyKind !== null}
                onClick={() => onRunResearch(researchFocus)}
              >
                {busyKind === 'research' ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {t('runningResearch')}
                  </>
                ) : (
                  <>
                    <Globe className="h-3.5 w-3.5" />
                    {t('runResearch')}
                  </>
                )}
              </Button>
            </div>

            {researchEntries.length === 0 ? (
              <p className="rounded-lg border border-dashed border-[var(--border)] p-4 text-xs leading-relaxed text-[var(--muted-foreground)]">
                {t('noWorkbenchHistory')}
              </p>
            ) : (
              researchEntries.map((entry) => {
                const p = entry.payload as ResearchPayload;
                return (
                  <div
                    key={entry.id}
                    className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--background)] p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px] text-[var(--muted-foreground)]">
                      <div className="flex items-center gap-1.5">
                        <Badge variant="secondary">
                          {t(`confidence_${p.confidence || 'medium'}` as DictKey)}
                        </Badge>
                        <span>
                          {p.rawSourcesCount ?? 0} {t('sourcesVerified')}
                        </span>
                      </div>
                      <span className="font-mono text-[10px]">
                        {entry.model} · {formatCostUsd(entry.costNanos)} ·{' '}
                        {formatShortTime(entry.createdAt, lang)}
                      </span>
                    </div>

                    {p.searchWarning && (
                      <div className="flex items-start gap-2 rounded-md border border-amber-300/70 bg-amber-50/70 p-2.5 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span className="leading-relaxed">{p.searchWarning}</span>
                      </div>
                    )}

                    <CollapsibleText
                      text={p.verdictSummary}
                      className="text-xs font-medium leading-relaxed whitespace-pre-wrap"
                      expandLabel={t('expandText')}
                      collapseLabel={t('collapseText')}
                    />

                    {p.queries && p.queries.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="text-[10px] text-[var(--muted-foreground)]">
                          {t('searchQueriesUsed')}:
                        </span>
                        {p.queries.map((q, i) => (
                          <span
                            key={i}
                            className="rounded bg-[var(--secondary)] px-1.5 py-0.5 font-mono text-[10px]"
                          >
                            {q}
                          </span>
                        ))}
                      </div>
                    )}

                    {p.evidenceCards && p.evidenceCards.length > 0 && (
                      <div className="space-y-2">
                        {p.evidenceCards.map((card, idx) => (
                          <div
                            key={idx}
                            className="space-y-1.5 rounded-lg border border-[var(--border)] bg-[var(--sidebar)] p-2.5 text-xs"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <Badge
                                variant={card.verdict === 'challenges' ? 'destructive' : 'outline'}
                              >
                                {t(`verdict_${card.verdict}` as DictKey)}
                              </Badge>
                              <a
                                href={card.sourceUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex max-w-[200px] items-center gap-1 truncate text-[11px] text-[var(--muted-foreground)] underline decoration-[var(--border)] underline-offset-2 hover:text-[var(--foreground)]"
                              >
                                <span className="truncate">{card.sourceTitle}</span>
                                <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                              </a>
                            </div>
                            <div className="font-medium leading-snug">{card.headline}</div>
                            {card.dataPoint && (
                              <div className="rounded bg-[var(--background)] px-2 py-1 font-mono text-[11px]">
                                {card.dataPoint}
                              </div>
                            )}
                            {card.analysis && (
                              <p className="leading-relaxed text-[var(--muted-foreground)]">
                                {card.analysis}
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {(p.blindSpots?.length > 0 || p.followUpQuestions?.length > 0) && (
                      <div className="space-y-1.5 border-t border-[var(--border)] pt-2.5">
                        <div className="text-[11px] font-medium text-[var(--muted-foreground)]">
                          {t('blindSpots')} / {t('followUpQuestions')}
                        </div>
                        <div className="space-y-1.5">
                          {[...(p.blindSpots ?? []), ...(p.followUpQuestions ?? [])].map((q, i) => (
                            <div
                              key={i}
                              className="flex items-start justify-between gap-2 rounded-md border border-dashed border-[var(--border)] px-2.5 py-1.5 text-xs"
                            >
                              <span className="leading-relaxed text-[var(--muted-foreground)]">{q}</span>
                              <button
                                type="button"
                                onClick={() => onSaveAsOpen(q)}
                                title={t('saveAsOpen')}
                                className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium hover:bg-[var(--accent)] cursor-pointer"
                              >
                                <CircleDashed className="h-3 w-3" />
                                {t('saveAsOpen')}
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {p.candidateSnippet && (
                      <div className="space-y-2 rounded-lg border border-dashed border-[var(--border)] bg-[var(--muted)]/40 p-3">
                        <div className="text-[10px] font-medium uppercase tracking-wider text-[var(--muted-foreground)]">
                          {t('candidateSnippet')}
                        </div>
                        <p className="text-xs leading-relaxed">{p.candidateSnippet}</p>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            size="xs"
                            onClick={() =>
                              onAdoptSnippet(
                                p.candidateSnippet,
                                'research',
                                'evidence',
                                p.evidenceCards?.map((c) => ({
                                  title: c.sourceTitle,
                                  url: c.sourceUrl,
                                  snippet: c.dataPoint,
                                })),
                              )
                            }
                          >
                            <ArrowDownToLine className="h-3 w-3" />
                            {t('adoptAsEvidence')}
                          </Button>
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => copyText(entry.id, p.candidateSnippet)}
                          >
                            {copiedId === entry.id ? (
                              <Check className="h-3 w-3" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                            {copiedId === entry.id ? t('copied') : t('copySnippet')}
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </>
        )}

        {/* DEDUCTION TAB */}
        {activeTab === 'deduction' && (
          <>
            <div className="space-y-2">
              <Textarea
                value={deducePrompt}
                onChange={(e) => setDeducePrompt(e.target.value)}
                placeholder={t('deducePromptPlaceholder')}
                className="min-h-[64px] bg-[var(--background)] text-xs"
              />
              <Button
                className="w-full"
                size="sm"
                disabled={!anchoredBlock?.text.trim() || busyKind !== null}
                onClick={() => onRunDeduce(deducePrompt)}
              >
                {busyKind === 'deduction' ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {t('runningDeduce')}
                  </>
                ) : (
                  <>
                    <GitBranch className="h-3.5 w-3.5" />
                    {t('runDeduce')}
                  </>
                )}
              </Button>
            </div>

            {deductionEntries.length === 0 ? (
              <p className="rounded-lg border border-dashed border-[var(--border)] p-4 text-xs leading-relaxed text-[var(--muted-foreground)]">
                {t('noWorkbenchHistory')}
              </p>
            ) : (
              deductionEntries.map((entry) => {
                const p = entry.payload as DeductionPayload;
                return (
                  <div key={entry.id} className="space-y-3">
                    <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3.5 space-y-1.5">
                      <div className="flex items-center justify-between text-[10px] text-[var(--muted-foreground)]">
                        <span className="font-semibold uppercase tracking-wider">
                          {t('coreTension')}
                        </span>
                        <span className="font-mono">
                          {entry.model} · {formatCostUsd(entry.costNanos)}
                        </span>
                      </div>
                      <CollapsibleText
                        text={p.coreTension}
                        className="text-xs font-medium leading-relaxed whitespace-pre-wrap"
                        expandLabel={t('expandText')}
                        collapseLabel={t('collapseText')}
                      />
                      {p.framingNote && (
                        <p className="text-xs leading-relaxed text-[var(--muted-foreground)]">
                          {p.framingNote}
                        </p>
                      )}
                    </div>

                    {p.branches?.map((br, idx) => (
                      <div
                        key={br.id || idx}
                        className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3.5 space-y-2.5 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold">
                            {idx + 1}. {br.title}
                          </span>
                          <Badge variant="outline">MECE #{idx + 1}</Badge>
                        </div>
                        <p className="leading-relaxed">{br.hypothesis}</p>

                        {(br.reasoningChain?.length > 0 ||
                          br.assumptions?.length > 0 ||
                          br.blindSpot ||
                          br.falsificationTest) && (() => {
                          const key = `${entry.id}_${br.id || idx}`;
                          const detailsOpen = Boolean(expandedBranches[key]);
                          return (
                            <div className="space-y-2">
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedBranches((prev) => ({ ...prev, [key]: !prev[key] }))
                                }
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer"
                              >
                                {detailsOpen ? (
                                  <ChevronUp className="h-3 w-3" />
                                ) : (
                                  <ChevronDown className="h-3 w-3" />
                                )}
                                {detailsOpen ? t('hideDetails') : t('showDetails')}
                              </button>
                              {detailsOpen && (
                                <div className="space-y-2 pt-0.5">
                                  {br.reasoningChain?.length > 0 && (
                                    <div className="space-y-1">
                                      <div className="text-[10px] font-medium uppercase tracking-wider text-[var(--muted-foreground)]">
                                        {t('reasoningChain')}
                                      </div>
                                      <ol className="list-decimal space-y-0.5 pl-4 text-[var(--muted-foreground)] leading-relaxed">
                                        {br.reasoningChain.map((step, i) => (
                                          <li key={i}>{step}</li>
                                        ))}
                                      </ol>
                                    </div>
                                  )}
                                  {br.assumptions?.length > 0 && (
                                    <div className="space-y-1">
                                      <div className="text-[10px] font-medium uppercase tracking-wider text-[var(--muted-foreground)]">
                                        {t('assumptions')}
                                      </div>
                                      <ul className="list-disc space-y-0.5 pl-4 text-[var(--muted-foreground)]">
                                        {br.assumptions.map((a, i) => (
                                          <li key={i}>{a}</li>
                                        ))}
                                      </ul>
                                    </div>
                                  )}
                                  {br.blindSpot && (
                                    <div className="rounded bg-[var(--secondary)]/70 px-2.5 py-1.5 leading-relaxed">
                                      <span className="font-medium">{t('blindSpot')}: </span>
                                      <span className="text-[var(--muted-foreground)]">
                                        {br.blindSpot}
                                      </span>
                                    </div>
                                  )}
                                  {br.falsificationTest && (
                                    <div className="rounded border border-[var(--border)] px-2.5 py-1.5 leading-relaxed">
                                      <span className="font-medium">
                                        {t('falsificationTest')}:{' '}
                                      </span>
                                      <span className="text-[var(--muted-foreground)]">
                                        {br.falsificationTest}
                                      </span>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })()}

                        {br.candidateSnippet && (
                          <div className="space-y-2 border-t border-[var(--border)] pt-2.5">
                            <p className="leading-relaxed text-[var(--foreground)]/90">
                              {br.candidateSnippet}
                            </p>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Button
                                size="xs"
                                onClick={() =>
                                  onAdoptSnippet(br.candidateSnippet, 'deduction', 'hypothesis')
                                }
                              >
                                <ArrowDownToLine className="h-3 w-3" />
                                {t('adoptAsHypothesis')}
                              </Button>
                              <Button
                                size="xs"
                                variant="secondary"
                                onClick={() =>
                                  onAdoptSnippet(br.candidateSnippet, 'deduction', 'breakdown')
                                }
                              >
                                {t('adoptAsBreakdown')}
                              </Button>
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={() =>
                                  copyText(`${entry.id}_${br.id}`, br.candidateSnippet)
                                }
                              >
                                {copiedId === `${entry.id}_${br.id}` ? (
                                  <Check className="h-3 w-3" />
                                ) : (
                                  <Copy className="h-3 w-3" />
                                )}
                                {copiedId === `${entry.id}_${br.id}`
                                  ? t('copied')
                                  : t('copySnippet')}
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    ))}

                    {p.missingVariables && p.missingVariables.length > 0 && (
                      <div className="rounded-lg border border-dashed border-[var(--border)] p-3 text-xs space-y-1.5">
                        <div className="font-medium text-[var(--muted-foreground)]">
                          {t('missingVariables')}
                        </div>
                        {p.missingVariables.map((v, i) => (
                          <div key={i} className="flex items-start justify-between gap-2">
                            <span className="text-[var(--muted-foreground)] leading-relaxed">{v}</span>
                            <button
                              type="button"
                              onClick={() => onSaveAsOpen(v)}
                              className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium hover:bg-[var(--accent)] cursor-pointer"
                            >
                              <CircleDashed className="h-3 w-3" />
                              {t('saveAsOpen')}
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </>
        )}

        {/* DIALOGUE TAB */}
        {activeTab === 'dialogue' && (
          <div className="flex h-full flex-col gap-3">
            <div className="space-y-3">
              {dialogueEntries.length === 0 ? (
                <p className="rounded-lg border border-dashed border-[var(--border)] p-4 text-xs leading-relaxed text-[var(--muted-foreground)]">
                  {t('noWorkbenchHistory')}
                </p>
              ) : (
                dialogueEntries.map((entry) => {
                  const p = entry.payload as DialoguePayload;
                  return (
                    <div key={entry.id} className="space-y-2 text-xs">
                      <div className="ml-6 rounded-lg bg-[var(--primary)] px-3 py-2 text-[var(--primary-foreground)] leading-relaxed">
                        {p.userMessage}
                      </div>
                      <div className="mr-3 space-y-2 rounded-lg border border-[var(--border)] bg-[var(--background)] p-3 leading-relaxed">
                        <CollapsibleText
                          text={p.reply}
                          className="whitespace-pre-wrap"
                          threshold={320}
                          expandLabel={t('expandText')}
                          collapseLabel={t('collapseText')}
                        />
                        {p.sharpQuestion && (
                          <div className="flex items-start justify-between gap-2 rounded bg-[var(--secondary)] px-2.5 py-1.5 text-[11px]">
                            <div>
                              <span className="font-semibold">{t('sharpQuestion')}: </span>
                              {p.sharpQuestion}
                            </div>
                            <button
                              type="button"
                              onClick={() => onSaveAsOpen(p.sharpQuestion)}
                              title={t('saveAsOpen')}
                              className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium hover:bg-[var(--accent)] cursor-pointer"
                            >
                              <CircleDashed className="h-3 w-3" />
                            </button>
                          </div>
                        )}
                        {p.candidateSnippet && (
                          <div className="space-y-1.5 border-t border-[var(--border)] pt-2">
                            <p className="text-[var(--muted-foreground)]">{p.candidateSnippet}</p>
                            <Button
                              size="xs"
                              onClick={() =>
                                onAdoptSnippet(p.candidateSnippet!, 'dialogue', 'explanation')
                              }
                            >
                              <ArrowDownToLine className="h-3 w-3" />
                              {t('adoptAsExplanation')}
                            </Button>
                          </div>
                        )}
                        <div className="text-right font-mono text-[10px] text-[var(--muted-foreground)]">
                          {entry.model} · {formatCostUsd(entry.costNanos)}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="mt-auto space-y-2 border-t border-[var(--border)] pt-3">
              <Textarea
                value={dialogueInput}
                onChange={(e) => setDialogueInput(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault();
                    handleSendDialogue();
                  }
                }}
                placeholder={t('dialoguePlaceholder')}
                className="min-h-[68px] bg-[var(--background)] text-xs"
              />
              <Button
                className="w-full"
                size="sm"
                disabled={!anchoredBlock?.text.trim() || !dialogueInput.trim() || busyKind !== null}
                onClick={handleSendDialogue}
              >
                {busyKind === 'dialogue' ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {t('sendingDialogue')}
                  </>
                ) : (
                  <>
                    <Send className="h-3.5 w-3.5" />
                    {t('sendDialogue')}
                  </>
                )}
              </Button>
            </div>
          </div>
        )}

        {/* AUDIT TAB */}
        {activeTab === 'audit' && (
          <>
            {/* Proof Inventory Card */}
            <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3.5 space-y-2.5">
              <div className="text-xs font-medium">{t('proofInventory')}</div>
              <div className="grid grid-cols-3 gap-1.5 text-center">
                {BLOCK_KINDS.map((k) => (
                  <div
                    key={k}
                    className="rounded-md border border-[var(--border)] bg-[var(--sidebar)] px-2 py-1.5"
                  >
                    <div className="font-mono text-sm font-semibold">{stats.countsByKind[k]}</div>
                    <div className="text-[10px] text-[var(--muted-foreground)]">
                      {t(`kind_${k}` as DictKey)}
                    </div>
                  </div>
                ))}
              </div>
              {stats.unsupportedHypothesisIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => onJumpToBlock(stats.unsupportedHypothesisIds[0])}
                  className="flex w-full items-center justify-between rounded-md border border-dashed border-zinc-400 px-2.5 py-1.5 text-left text-[11px] hover:bg-[var(--accent)] cursor-pointer"
                >
                  <span>
                    {stats.unsupportedHypothesisIds.length} {t('unsupportedHypothesesWarn')}
                  </span>
                  <span className="underline">{t('jumpToBlock')}</span>
                </button>
              )}
            </div>

            {/* Live Branch Weight Meter */}
            <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between text-xs font-medium">
                <span>{t('sectionWeights')}</span>
                <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                  {stats.totalChars} {t('charsCount')}
                </span>
              </div>
              <div className="space-y-1.5">
                {stats.branches.map((br) => (
                  <button
                    key={br.blockId}
                    type="button"
                    onClick={() => onJumpToBlock(br.blockId)}
                    className="block w-full text-left group cursor-pointer"
                  >
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="truncate group-hover:underline">
                        [{t(`kind_${br.kind}` as DictKey)}] {br.label}
                      </span>
                      <span className="font-mono text-[var(--muted-foreground)] shrink-0 ml-2">
                        {br.sharePct}% ({br.charCount})
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[var(--secondary)]">
                      <div
                        className="h-full rounded-full bg-[var(--primary)]/80"
                        style={{ width: `${Math.max(br.sharePct, 2)}%` }}
                      />
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <Button className="w-full" size="sm" disabled={busyKind !== null} onClick={onRunAudit}>
              {busyKind === 'audit' ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {t('runningAudit')}
                </>
              ) : (
                <>
                  <Scale className="h-3.5 w-3.5" />
                  {t('runAudit')}
                </>
              )}
            </Button>

            {auditEntries.map((entry) => {
              const p = entry.payload as StructureAuditPayload;
              return (
                <div key={entry.id} className="space-y-4">
                  <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-xs">
                        <span className="text-[var(--muted-foreground)]">
                          {t('thesisClarity')}:
                        </span>
                        <Badge variant="secondary">
                          {t(`clarity_${p.thesisClarity || 'mixed'}` as DictKey)}
                        </Badge>
                      </div>
                      <span className="font-mono text-[10px] text-[var(--muted-foreground)]">
                        {entry.model} · {formatCostUsd(entry.costNanos)}
                      </span>
                    </div>
                    <CollapsibleText
                      text={p.overallSummary}
                      className="text-xs leading-relaxed whitespace-pre-wrap"
                      expandLabel={t('expandText')}
                      collapseLabel={t('collapseText')}
                    />
                  </div>

                  {renderIssueGroup(t('argumentSplits'), p.argumentSplits ?? [])}
                  {renderIssueGroup(t('balanceIssues'), p.balanceIssues ?? [])}
                  {renderIssueGroup(t('unsupportedClaims'), p.unsupportedClaims ?? [])}

                  {p.nextActions && p.nextActions.length > 0 && (
                    <div className="space-y-1.5 rounded-xl border border-[var(--border)] bg-[var(--background)] p-3.5 text-xs">
                      <div className="font-semibold">{t('nextActions')}</div>
                      <ol className="list-decimal space-y-1 pl-4 leading-relaxed text-[var(--muted-foreground)]">
                        {p.nextActions.map((act, i) => (
                          <li key={i}>{act}</li>
                        ))}
                      </ol>
                    </div>
                  )}
                </div>
              );
            })}
          </>
        )}
      </div>
    </aside>
  );
}
