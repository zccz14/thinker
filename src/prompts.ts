import type { ChatMessage, NormSearchSource } from './norm';
import type { DocumentStats, ThinkerBlock, ThinkerMarkupV1 } from './markup';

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
    'AUTHOR VOICE CALIBRATION (Learn from how the author rewrote prior AI drafts into their own voice — match their conciseness, lexical sharpness, rhythm, and skepticism; avoid fluffy AI tropes):',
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

export function formatEssayContext(
  title: string,
  markup: ThinkerMarkupV1,
  targetBlockId?: string,
): string {
  const lines: string[] = [`Essay Title: ${title || '(Untitled)'}`];
  for (const block of markup.blocks) {
    const marker = block.id === targetBlockId ? ' >>> [TARGET BLOCK]' : '';
    const originTag =
      block.origin === 'human' ? 'H' : block.origin === 'human_edited_ai' ? 'H~AI' : 'AI';
    lines.push(`[${block.id} | ${block.kind} | ${originTag}]${marker} ${block.text}`);
  }
  return lines.join('\n');
}

function langInstruction(lang: 'zh' | 'en'): string {
  return lang === 'zh'
    ? 'Respond strictly in crisp, intellectual Simplified Chinese (unless quoting English primary sources).'
    : 'Respond strictly in crisp, intellectual English.';
}

export function buildSearchPlanMessages(
  title: string,
  block: ThinkerBlock,
  markup: ThinkerMarkupV1,
  userFocus: string,
  lang: 'zh' | 'en',
): ChatMessage[] {
  return [
    {
      role: 'system',
      content: [
        'You are a rigorous empirical research planner for Thinker.',
        'Given a target claim/question from an essay in progress, generate 2 to 3 targeted web search queries designed to BOTH verify AND falsify the claim with hard numbers, primary reports, or empirical studies.',
        'Each query MUST be under 95 characters, concise like a search engine query.',
        'Return strict JSON: {"queries": ["query 1", "query 2", "query 3"]}.',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        formatEssayContext(title, markup, block.id),
        userFocus.trim() ? `\nAuthor's specific verification focus: ${userFocus.trim()}` : '',
        `\nTarget block to verify (${block.kind}):\n${block.text}`,
        `\nLanguage context: ${lang}`,
      ].join('\n'),
    },
  ];
}

export function buildResearchSynthesisMessages(options: {
  title: string;
  block: ThinkerBlock;
  markup: ThinkerMarkupV1;
  userFocus: string;
  sources: NormSearchSource[];
  styleSamples: StyleSampleRecord[];
  lang: 'zh' | 'en';
}): ChatMessage[] {
  const styleBlock = formatStyleCalibration(options.styleSamples);
  const sourcesText =
    options.sources.length === 0
      ? '(No live web search results were returned. Be completely honest that no external sources were fetched; do NOT fabricate URLs or data points.)'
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
        'You are Thinker’s empirical verification analyst. Your job is NOT to flatter the author—it is to pressure-test their claim with real evidence.',
        langInstruction(options.lang),
        'HARD RULES:',
        '1. Every sourceUrl in evidenceCards MUST be copied verbatim from the PROVIDED SOURCES list. Never invent or alter a URL.',
        '2. Explicitly separate evidence that supports, challenges, or nuances the claim.',
        '3. Provide concrete numbers, dates, or named studies from the sources whenever available.',
        '4. candidateSnippet must be a tight, pickable 1–2 sentence prose candidate (never a bloated essay) matching the author’s voice.',
        styleBlock,
        'Return strict JSON with exact keys:',
        '{"verdictSummary": string, "confidence": "high"|"medium"|"low", "evidenceCards": [{"verdict":"supports"|"challenges"|"nuances","headline":string,"dataPoint":string,"analysis":string,"sourceTitle":string,"sourceUrl":string}], "blindSpots": string[], "followUpQuestions": string[], "candidateSnippet": string}',
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
    {
      role: 'user',
      content: [
        formatEssayContext(options.title, options.markup, options.block.id),
        options.userFocus.trim() ? `\nSpecific question: ${options.userFocus.trim()}` : '',
        `\nTARGET BLOCK (${options.block.kind}):\n${options.block.text}`,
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
  for (const s of realSources) {
    allowedUrls.set(s.url.trim(), s);
  }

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
  markup: ThinkerMarkupV1;
  userPrompt: string;
  styleSamples: StyleSampleRecord[];
  lang: 'zh' | 'en';
}): ChatMessage[] {
  const styleBlock = formatStyleCalibration(options.styleSamples);
  return [
    {
      role: 'system',
      content: [
        'You are Thinker’s rigorous reasoning & hypothesis deduction engine.',
        'The author is exploring a pivotal thought and wants MECE, logically complete branches BEFORE deciding what enters their essay.',
        langInstruction(options.lang),
        'HARD RULES:',
        '1. Produce 3 to 4 genuinely distinct, mutually exclusive or orthogonal deduction branches — NOT 3 phrasings of the same safe platitude.',
        '2. Each branch must expose its hidden assumptions, logical chain (2–4 crisp steps), main blind spot, and a falsification test.',
        '3. Each branch includes a tight, high-density candidateSnippet (1–3 sentences) written in the author’s style so the author can pick and rewrite it if desired.',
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
        formatEssayContext(options.title, options.markup, options.block.id),
        `\nTARGET BLOCK (${options.block.kind}):\n${options.block.text}`,
        options.userPrompt.trim()
          ? `\nAuthor’s deduction angle / prompt: ${options.userPrompt.trim()}`
          : '\nDerive complete, contrasting analytical paths from this block.',
      ].join('\n'),
    },
  ];
}

export function buildDialogueMessages(options: {
  title: string;
  block: ThinkerBlock;
  markup: ThinkerMarkupV1;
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
        'You are Thinker’s parallel thinking sparring partner, anchored strictly to one block in the author’s essay.',
        langInstruction(options.lang),
        'HARD RULES:',
        '1. Be sharp, intellectually honest, and non-sycophantic. Challenge fuzzy premises instead of agreeing.',
        '2. Keep replies compact and structured — no filler intros or generic encouragement.',
        '3. Return strict JSON: {"reply": string, "candidateSnippet": string | null, "sharpQuestion": string}.',
        '   Set candidateSnippet only when a crisp 1–2 sentence formulation emerged that the author might want to pick into the essay (matching their voice).',
        styleBlock,
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
    {
      role: 'user',
      content: [
        formatEssayContext(options.title, options.markup, options.block.id),
        `\nANCHORED BLOCK (${options.block.kind}):\n${options.block.text}`,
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
  markup: ThinkerMarkupV1;
  stats: DocumentStats;
  lang: 'zh' | 'en';
}): ChatMessage[] {
  const sectionReport = options.stats.sections
    .map((s) => `- [${s.blockId}] ${s.heading}: ${s.charCount} chars (${s.sharePct}%), ${s.blockCount} blocks`)
    .join('\n');

  return [
    {
      role: 'system',
      content: [
        'You are Thinker’s structural editor performing a full-essay architecture audit.',
        'Focus specifically on three failure modes of deep analytical writing:',
        '  1. argumentSplits: Where a hypothesis forks into multiple sub-arguments and loses convergence or fails to close.',
        '  2. balanceIssues: Where the essay is top-heavy, bottom-heavy, or spends disproportionate space on setup vs. core proof.',
        '  3. unsupportedClaims: Specific claims/hypotheses lacking empirical data, mechanism, or evidence.',
        langInstruction(options.lang),
        'Reference exact blockIds from the essay whenever pointing to an issue. Never rewrite the essay.',
        'Return strict JSON:',
        '{"overallSummary": string, "thesisClarity": "sharp"|"mixed"|"diffuse", "argumentSplits": [{"blockId":string,"section":string,"severity":"high"|"medium"|"low","issue":string,"suggestion":string}], "balanceIssues": [...], "unsupportedClaims": [...], "nextActions": string[]}',
      ].join('\n\n'),
    },
    {
      role: 'user',
      content: [
        formatEssayContext(options.title, options.markup),
        `\nMEASURED SECTION WEIGHTS (Total ${options.stats.totalChars} chars, ${options.stats.totalBlocks} blocks):\n${sectionReport}`,
      ].join('\n'),
    },
  ];
}
