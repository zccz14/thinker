import type { ChatMessage, NormSearchSource } from './norm';
import type { DocumentStats, ThinkerBlock, ThinkerMarkupV2 } from './markup';

export interface StyleSampleRecord {
  id: string;
  aiText: string;
  humanText: string;
  pinned: boolean;
}

export interface EvidenceCard {
  verdict: 'supports' | 'challenges' | 'nuances';
  headline: string;
  dataPoint: string;
  analysis: string;
  sourceTitle: string;
  sourceUrl: string;
}

export interface ResearchPayload {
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

export interface DeductionBranch {
  id: string;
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
  branches: DeductionBranch[];
  missingVariables: string[];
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

export const PLAIN_LANGUAGE_DISCIPLINE = [
  'LANGUAGE VALUE (NON-NEGOTIABLE):',
  '- Write like a mathematician or physicist doing a proof—NOT like a columnist or essayist.',
  '- Use the plainest, shortest, most direct everyday sentences possible.',
  '- Strictly FORBID ornate rhetoric, lyrical prose, grand metaphors, buzzwords, or AI clichés (e.g., "值得注意的是", "综上所述", "范式转移", "赋能", "本质上来说", "It is worth noting", "fundamentally transforms", "tapestry", "delve").',
  '- State only premises, causal steps, numbers, edge cases, counterexamples, and explicit unknowns.',
].join('\n');

export function extractJsonFromModelOutput(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start !== -1 && end > start) {
      const parsed = JSON.parse(candidate.slice(start, end + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    }
  }
  throw new Error('Model did not return a valid JSON object');
}

export function formatStyleCalibration(samples: StyleSampleRecord[]): string {
  if (samples.length === 0) return '';
  const selected = samples.slice(0, 6);
  const lines = [
    'AUTHOR VOICE CALIBRATION (Match how the author stripped AI verbosity down to plain, direct reasoning):',
  ];
  for (let i = 0; i < selected.length; i += 1) {
    const s = selected[i];
    lines.push(
      `[Example ${i + 1}]`,
      `AI Draft: ${s.aiText.slice(0, 500)}`,
      `Author Rewrite: ${s.humanText.slice(0, 500)}`,
    );
  }
  return lines.join('\n');
}

export function formatProofContext(
  title: string,
  markup: ThinkerMarkupV2,
  targetBlockId?: string,
): string {
  const lines: string[] = [`Proof Topic: ${title || '(Untitled)'}`];
  for (const block of markup.blocks) {
    const indent = '  '.repeat(block.depth);
    const marker = block.id === targetBlockId ? ' >>> [TARGET NODE]' : '';
    const originTag =
      block.origin === 'human' ? 'H' : block.origin === 'human_edited_ai' ? 'H~AI' : 'AI';
    lines.push(`${indent}[${block.id} | ${block.kind.toUpperCase()} | d${block.depth} | ${originTag}]${marker} ${block.text}`);
  }
  return lines.join('\n');
}

function langInstruction(lang: 'zh' | 'en'): string {
  return lang === 'zh'
    ? 'Respond in plain, unadorned, concise Simplified Chinese (unless quoting English primary sources).'
    : 'Respond in plain, unadorned, concise English.';
}

export function buildSearchPlanMessages(
  title: string,
  block: ThinkerBlock,
  markup: ThinkerMarkupV2,
  userFocus: string,
  lang: 'zh' | 'en',
): ChatMessage[] {
  return [
    {
      role: 'system',
      content: [
        'You are an empirical verification planner for Thinker.',
        'Given a target proof node (question/hypothesis/explanation/open), generate 2 to 3 concise search queries aimed at BOTH confirming AND falsifying it with primary data, statistics, or empirical studies.',
        'Each query MUST be under 95 characters.',
        'Return strict JSON: {"queries": ["query 1", "query 2", "query 3"]}.',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        formatProofContext(title, markup, block.id),
        userFocus.trim() ? `\nSpecific verification focus: ${userFocus.trim()}` : '',
        `\nTarget node (${block.kind}):\n${block.text}`,
        `\nLanguage context: ${lang}`,
      ].join('\n'),
    },
  ];
}

export function buildResearchSynthesisMessages(options: {
  title: string;
  block: ThinkerBlock;
  markup: ThinkerMarkupV2;
  userFocus: string;
  sources: NormSearchSource[];
  styleSamples: StyleSampleRecord[];
  lang: 'zh' | 'en';
}): ChatMessage[] {
  const styleBlock = formatStyleCalibration(options.styleSamples);
  const sourcesText =
    options.sources.length === 0
      ? '(No live web search results were returned. State this plainly; NEVER fabricate URLs or data.)'
      : options.sources
          .slice(0, 14)
          .map(
            (s, idx) =>
              `[${idx + 1}] Title: ${s.title ?? '(untitled)'}\nURL: ${s.url}\nSnippet: ${s.snippet ?? '(no snippet)'}`,
          )
          .join('\n\n');

  return [
    {
      role: 'system',
      content: [
        'You are Thinker’s empirical proof verifier. Pressure-test the claim with hard evidence; never flatter.',
        PLAIN_LANGUAGE_DISCIPLINE,
        langInstruction(options.lang),
        'HARD RULES:',
        '1. Every sourceUrl in evidenceCards MUST be copied verbatim from PROVIDED LIVE WEB SOURCES. Never invent a URL.',
        '2. Separate evidence into supports, challenges, or nuances with concrete numbers/dates.',
        '3. candidateSnippet must be a single plain, factual Evidence statement (1–2 short sentences) the author can pick into the proof.',
        '4. Put any unresolved data gaps into blindSpots and followUpQuestions so the author can save them as Open nodes.',
        styleBlock,
        'Return strict JSON:',
        '{"verdictSummary": string, "confidence": "high"|"medium"|"low", "evidenceCards": [{"verdict":"supports"|"challenges"|"nuances","headline":string,"dataPoint":string,"analysis":string,"sourceTitle":string,"sourceUrl":string}], "blindSpots": string[], "followUpQuestions": string[], "candidateSnippet": string}',
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
    {
      role: 'user',
      content: [
        formatProofContext(options.title, options.markup, options.block.id),
        options.userFocus.trim() ? `\nSpecific question: ${options.userFocus.trim()}` : '',
        `\nTARGET NODE (${options.block.kind}):\n${options.block.text}`,
        `\nPROVIDED LIVE WEB SOURCES:\n${sourcesText}`,
      ].join('\n'),
    },
  ];
}

export function verifyEvidenceCards(
  rawCards: unknown,
  realSources: NormSearchSource[],
): EvidenceCard[] {
  if (!Array.isArray(rawCards)) return [];
  const allowedUrls = new Map<string, NormSearchSource>();
  for (const s of realSources) allowedUrls.set(s.url.trim(), s);

  const out: EvidenceCard[] = [];
  for (const item of rawCards) {
    if (!item || typeof item !== 'object') continue;
    const c = item as Record<string, unknown>;
    const rawUrl = typeof c.sourceUrl === 'string' ? c.sourceUrl.trim() : '';
    const matched = allowedUrls.get(rawUrl);
    if (!matched) continue;

    const verdict =
      c.verdict === 'supports' || c.verdict === 'challenges' || c.verdict === 'nuances'
        ? c.verdict
        : 'nuances';
    out.push({
      verdict,
      headline: typeof c.headline === 'string' ? c.headline.trim() : matched.title ?? rawUrl,
      dataPoint: typeof c.dataPoint === 'string' ? c.dataPoint.trim() : '',
      analysis: typeof c.analysis === 'string' ? c.analysis.trim() : '',
      sourceTitle:
        typeof c.sourceTitle === 'string' && c.sourceTitle.trim()
          ? c.sourceTitle.trim()
          : matched.title ?? rawUrl,
      sourceUrl: matched.url,
    });
  }
  return out;
}

export function buildDeductionMessages(options: {
  title: string;
  block: ThinkerBlock;
  markup: ThinkerMarkupV2;
  userPrompt: string;
  styleSamples: StyleSampleRecord[];
  lang: 'zh' | 'en';
}): ChatMessage[] {
  const styleBlock = formatStyleCalibration(options.styleSamples);
  return [
    {
      role: 'system',
      content: [
        'You are Thinker’s rigorous logical deduction engine.',
        'Treat the author’s node like a theorem or open problem and derive a MECE set of contrasting logical paths BEFORE anything enters the proof.',
        PLAIN_LANGUAGE_DISCIPLINE,
        langInstruction(options.lang),
        'HARD RULES:',
        '1. Produce 3 to 4 mutually exclusive or orthogonal branches—never cosmetic rewordings of the same point.',
        '2. For each branch, list explicit assumptions, 2–4 crisp causal steps (reasoningChain), the primary blindSpot, and a concrete falsificationTest.',
        '3. candidateSnippet must be 1–2 plain, direct sentences ready to be adopted as a Hypothesis, Breakdown, or Explanation.',
        '4. Put genuinely unanswerable unknowns into missingVariables so the author can store them as Open nodes.',
        styleBlock,
        'Return strict JSON:',
        '{"coreTension": string, "framingNote": string, "branches": [{"id": string, "title": string, "hypothesis": string, "reasoningChain": string[], "assumptions": string[], "blindSpot": string, "falsificationTest": string, "candidateSnippet": string}], "missingVariables": string[]}',
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
    {
      role: 'user',
      content: [
        formatProofContext(options.title, options.markup, options.block.id),
        `\nTARGET NODE (${options.block.kind}):\n${options.block.text}`,
        options.userPrompt.trim()
          ? `\nAuthor’s deduction constraint: ${options.userPrompt.trim()}`
          : '\nDerive complete, contrasting logical branches for this node.',
      ].join('\n'),
    },
  ];
}

export function buildDialogueMessages(options: {
  title: string;
  block: ThinkerBlock;
  markup: ThinkerMarkupV2;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  userMessage: string;
  styleSamples: StyleSampleRecord[];
  lang: 'zh' | 'en';
}): ChatMessage[] {
  const styleBlock = formatStyleCalibration(options.styleSamples);
  const messages: ChatMessage[] = [
    {
      role: 'system',
      content: [
        'You are Thinker’s proof sparring partner, anchored to one logical node.',
        PLAIN_LANGUAGE_DISCIPLINE,
        langInstruction(options.lang),
        'HARD RULES:',
        '1. Attack weak premises, hidden leaps, and ambiguous definitions directly.',
        '2. Return strict JSON: {"reply": string, "candidateSnippet": string | null, "sharpQuestion": string}.',
        '   Only set candidateSnippet when a plain 1–2 sentence proof step emerged.',
        styleBlock,
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
    {
      role: 'user',
      content: [
        formatProofContext(options.title, options.markup, options.block.id),
        `\nANCHORED NODE (${options.block.kind}):\n${options.block.text}`,
      ].join('\n'),
    },
  ];

  for (const turn of options.history.slice(-10)) {
    messages.push({ role: turn.role, content: turn.content });
  }
  messages.push({ role: 'user', content: options.userMessage });
  return messages;
}

export function buildStructureAuditMessages(options: {
  title: string;
  markup: ThinkerMarkupV2;
  stats: DocumentStats;
  lang: 'zh' | 'en';
}): ChatMessage[] {
  const branchReport = options.stats.branches
    .map((b) => `- [${b.blockId} | ${b.kind}] ${b.label}: ${b.charCount} chars (${b.sharePct}%), ${b.blockCount} nodes`)
    .join('\n');

  const kindSummary = Object.entries(options.stats.countsByKind)
    .map(([k, v]) => `${k}=${v}`)
    .join(', ');

  return [
    {
      role: 'system',
      content: [
        'You are Thinker’s proof referee auditing the logical integrity of an argument.',
        PLAIN_LANGUAGE_DISCIPLINE,
        langInstruction(options.lang),
        'Check three exact failure modes:',
        '  1. argumentSplits: Where a Question, Hypothesis, or Breakdown forks into branches that never converge, or leaves an unanswered Question that should be explicitly turned into an Open node.',
        '  2. balanceIssues: Where proof effort is lopsided (too much setup, too little explanation/evidence on core branches).',
        '  3. unsupportedClaims: Specific Hypotheses or Explanations lacking empirical Evidence or mechanism.',
        'Reference exact blockIds. Never rewrite the essay.',
        'Return strict JSON:',
        '{"overallSummary": string, "thesisClarity": "sharp"|"mixed"|"diffuse", "argumentSplits": [{"blockId":string,"section":string,"severity":"high"|"medium"|"low","issue":string,"suggestion":string}], "balanceIssues": [...], "unsupportedClaims": [...], "nextActions": string[]}',
      ].join('\n\n'),
    },
    {
      role: 'user',
      content: [
        formatProofContext(options.title, options.markup),
        `\nNODE INVENTORY (${kindSummary}; total ${options.stats.totalChars} chars; hypotheses without local evidence: ${options.stats.unsupportedHypothesisIds.join(', ') || 'none'})`,
        `\nBRANCH WEIGHTS:\n${branchReport}`,
      ].join('\n'),
    },
  ];
}
