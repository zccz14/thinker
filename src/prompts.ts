import {
  sanitizeHttpUrl,
  type DocumentStats,
  type ThinkerBlock,
  type ThinkerMarkup,
} from './markup';
import { stripReasoningMarkup, type ChatMessage, type NormSearchSource } from './norm';

export type ContentLanguage = 'zh' | 'en';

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
  adoptText: string;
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
  evidenceCards: EvidenceCard[];
  blindSpots: string[];
  followUpQuestions: string[];
  candidateSnippet: string;
  rawSourcesCount: number;
}

export interface DeductionBranch {
  id: string;
  axis: string;
  title: string;
  hypothesis: string;
  reasoningChain: string[];
  assumptions: string[];
  blindSpot: string;
  falsificationTest: string;
  candidateSnippet: string;
}

export interface DeductionPayload {
  mode?: 'deduction' | 'induction';
  sourceFactIds?: string[];
  sourceFactPreviews?: string[];
  coreTension: string;
  framingNote: string;
  branches: DeductionBranch[];
  missingVariables: string[];
}

export interface DialoguePayload {
  userMessage: string;
  reply: string;
  candidateSnippet: string | null;
  sharpQuestion: string;
}

export interface StructureAuditIssue {
  blockId: string;
  section: string;
  severity: 'high' | 'medium' | 'low';
  issue: string;
  suggestion: string;
}

export interface StructureAuditPayload {
  overallSummary: string;
  thesisClarity: 'sharp' | 'mixed' | 'diffuse';
  argumentSplits: StructureAuditIssue[];
  balanceIssues: StructureAuditIssue[];
  unsupportedClaims: StructureAuditIssue[];
  nextActions: string[];
}

export const PLAIN_LANGUAGE_DISCIPLINE = [
  'LANGUAGE & STYLE DISCIPLINE (NON-NEGOTIABLE):',
  '- Thinker serves logical reasoning (induction & deduction), NEVER prose or essay embellishment.',
  '- Use the plainest, shortest, most direct words possible. Zero flowery metaphors, zero filler intros ("It is worth noting...", "In essence..."), zero rhetorical padding.',
  '- Prefer concrete nouns, explicit causal verbs, and falsifiable conditions.',
].join('\n');

export const PLAIN_LANGUAGE_DISCIPLINE_ZH = [
  '语言与文风铁律（不可违背）：',
  '- Thinker 只服务于逻辑思考（归纳与演绎），绝不写散文、绝不润色抒情。',
  '- 必须使用最朴素、最简洁、最直接的语言。严禁华丽辞藻、比喻堆砌与 AI 套话（如「值得注意的是」「本质上」「综上所述」「不可否认」）。',
  '- 每句话只表达一个清晰事实、因果关系或可证伪条件，能用 15 个字说清就绝不用 30 个字。',
].join('\n');

function countLanguageSignals(text: string): { han: number; latinLetters: number } {
  const han = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const latinLetters = (text.match(/[A-Za-z]/g) ?? []).length;
  return { han, latinLetters };
}

export function detectContentLanguage(options: {
  targetText?: string;
  userInput?: string;
  title?: string;
  subtitle?: string;
  blocks?: Array<{ text: string }>;
  fallback?: ContentLanguage;
}): ContentLanguage {
  const fallback: ContentLanguage = options.fallback === 'en' ? 'en' : 'zh';

  const decide = (text: string): ContentLanguage | null => {
    const trimmed = text.trim();
    if (!trimmed) return null;
    const { han, latinLetters } = countLanguageSignals(trimmed);
    if (han === 0 && latinLetters === 0) return null;
    if (han >= 2 && han * 3 >= latinLetters) return 'zh';
    if (latinLetters >= 6 && han * 3 < latinLetters) return 'en';
    if (han > 0 && latinLetters === 0) return 'zh';
    if (latinLetters > 0 && han === 0) return 'en';
    return null;
  };

  const primary = [options.userInput ?? '', options.targetText ?? ''].join(' ');
  const primaryDecision = decide(primary);
  if (primaryDecision) return primaryDecision;

  const docText = [
    options.title ?? '',
    options.subtitle ?? '',
    ...(options.blocks ?? []).map((b) => b.text),
  ].join(' ');
  const docDecision = decide(docText);
  if (docDecision) return docDecision;

  return fallback;
}

function findBalancedJsonObjects(text: string): string[] {
  const candidates: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}') {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && start !== -1) {
          candidates.push(text.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }
  return candidates;
}

function tryParseObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore
  }
  return null;
}

export function extractJsonFromModelOutput(raw: string): Record<string, unknown> {
  const cleaned = stripReasoningMarkup(raw);
  if (!cleaned) {
    throw new Error('Model returned empty content after stripping reasoning tags');
  }

  const direct = tryParseObject(cleaned);
  if (direct) return direct;

  const fenceMatches = Array.from(cleaned.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi));
  for (let i = fenceMatches.length - 1; i >= 0; i -= 1) {
    const inner = fenceMatches[i][1]?.trim();
    if (!inner) continue;
    const parsed = tryParseObject(inner);
    if (parsed) return parsed;
  }

  const balanced = findBalancedJsonObjects(cleaned);
  for (let i = balanced.length - 1; i >= 0; i -= 1) {
    const parsed = tryParseObject(balanced[i]);
    if (parsed) return parsed;
  }

  throw new Error('Model did not return a valid JSON object');
}

export function looksLikeChainOfThought(raw: string): boolean {
  const trimmed = stripReasoningMarkup(raw);
  if (!trimmed) return true;
  if (trimmed.startsWith('{') || trimmed.startsWith('```')) return true;

  const head = trimmed.slice(0, 260);
  const cotPatterns = [
    /^(we need to|let'?s |first,\s*let'?s|okay,\s*let'?s|i need to|thinking process:|step 1[:.]|to verify this claim|the user wants|let me )/i,
    /^(我们需要|让我先|首先[，,]\s*(我们|需要|分析)|思考过程[:：]|第一步[:：]|分析[:：])/,
    /\bSource\s+1\s*:/i,
    /\bSource\s+2\s*:/i,
  ];
  return cotPatterns.some((re) => re.test(head) || re.test(trimmed.slice(0, 800)));
}

export function clampText(text: string, maxChars: number): string {
  const normalized = text.replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').trim();
  if (normalized.length <= maxChars) return normalized;
  const slice = normalized.slice(0, maxChars - 1);
  const boundary = Math.max(
    slice.lastIndexOf('。'),
    slice.lastIndexOf('！'),
    slice.lastIndexOf('？'),
    slice.lastIndexOf('. '),
    slice.lastIndexOf('; '),
    slice.lastIndexOf('；'),
  );
  if (boundary >= Math.floor(maxChars * 0.6)) {
    return slice.slice(0, boundary + 1).trim();
  }
  return `${slice.trimEnd()}…`;
}

/**
 * Strip leaked reasoning tags (e.g. <think>...</think>) from decoded JSON text fields
 * before clamping, preventing CoT markup from sneaking inside JSON string values.
 */
export function sanitizeModelText(raw: unknown, maxChars: number): string {
  if (typeof raw !== 'string') return '';
  const cleaned = stripReasoningMarkup(raw);
  if (!cleaned) return '';
  return clampText(cleaned, maxChars);
}

export function buildJsonRepairMessages(
  rawDraft: string,
  schemaHint: string,
  lang: ContentLanguage,
): ChatMessage[] {
  const trimmedDraft = stripReasoningMarkup(rawDraft).slice(-3500);
  if (lang === 'zh') {
    return [
      {
        role: 'system',
        content: [
          '你是严格的 JSON 压缩提取器。',
          '把给定草稿中的核心结论压缩为指定结构的合法 JSON 对象。',
          '要求：',
          '1. 只输出 JSON，不要输出任何分析、思考过程或 Markdown 围栏。',
          '2. 所有文字字段必须使用最朴素、极简的简体中文，删除一切过程性废话。',
          `目标 JSON 结构：${schemaHint}`,
        ].join('\n'),
      },
      {
        role: 'user',
        content: `将以下草稿压缩提取为紧凑的简体中文 JSON：\n\n${trimmedDraft}`,
      },
    ];
  }

  return [
    {
      role: 'system',
      content: [
        'You are a strict JSON condenser.',
        'Extract only the final conclusions from the draft into the exact JSON schema below.',
        'Rules:',
        '1. Output ONLY raw JSON. No reasoning trace, no markdown fences, no commentary.',
        '2. Keep every field plain, direct, and minimal English.',
        `Target JSON schema: ${schemaHint}`,
      ].join('\n'),
    },
    {
      role: 'user',
      content: `Condense this draft into compact English JSON:\n\n${trimmedDraft}`,
    },
  ];
}

export function formatStyleCalibration(
  samples: StyleSampleRecord[],
  lang: ContentLanguage = 'en',
): string {
  if (samples.length === 0) return '';
  const selected = samples.slice(0, 6);
  if (lang === 'zh') {
    const lines = ['作者风格校准（学习作者如何把 AI 废话删改回最朴素直接的表达）：'];
    for (let i = 0; i < selected.length; i += 1) {
      const s = selected[i];
      lines.push(
        `[样本 ${i + 1}]`,
        `AI 原文：${s.aiText.slice(0, 320)}`,
        `作者改写：${s.humanText.slice(0, 320)}`,
      );
    }
    return lines.join('\n');
  }

  const lines = [
    'AUTHOR VOICE CALIBRATION (Match how the author stripped AI verbosity down to plain, direct reasoning):',
  ];
  for (let i = 0; i < selected.length; i += 1) {
    const s = selected[i];
    lines.push(
      `[Example ${i + 1}]`,
      `AI Draft: ${s.aiText.slice(0, 320)}`,
      `Author Rewrite: ${s.humanText.slice(0, 320)}`,
    );
  }
  return lines.join('\n');
}

export function formatProofContext(
  title: string,
  markup: ThinkerMarkup,
  targetBlockId?: string | string[],
  lang: ContentLanguage = 'en',
  subtitle?: string,
): string {
  const targetSet = new Set(
    Array.isArray(targetBlockId) ? targetBlockId : targetBlockId ? [targetBlockId] : [],
  );
  const header =
    lang === 'zh'
      ? `思考主题：${title || '（未命名）'}`
      : `Reasoning Topic: ${title || '(Untitled)'}`;
  const lines: string[] = [header];
  const cleanSubtitle = subtitle?.trim();
  if (cleanSubtitle) {
    lines.push(
      lang === 'zh'
        ? `讨论边界 / 前提：${cleanSubtitle}`
        : `Scope / Premise: ${cleanSubtitle}`,
    );
  }
  for (const block of markup.blocks) {
    const indent = '  '.repeat(block.depth);
    const marker = targetSet.has(block.id)
      ? lang === 'zh'
        ? ' >>> [当前选中]'
        : ' >>> [SELECTED]'
      : '';
    const originTag =
      block.origin === 'human' ? 'H' : block.origin === 'human_edited_ai' ? 'H~AI' : 'AI';
    lines.push(
      `${indent}[${block.id} | ${block.kind.toUpperCase()} | d${block.depth} | ${originTag}]${marker} ${block.text}`,
    );
  }
  return lines.join('\n');
}

export function buildSearchPlanMessages(
  title: string,
  block: ThinkerBlock,
  markup: ThinkerMarkup,
  userFocus: string,
  lang: ContentLanguage,
  subtitle?: string,
): ChatMessage[] {
  if (lang === 'zh') {
    return [
      {
        role: 'system',
        content: [
          '你是 Thinker 的联网事实检索规划器。',
          '针对锚定的判断或问题，生成 2 到 3 条简短、精准的搜索查询词，用于同时查找支持事实与反例/边界数据。',
          '规则：',
          '1. 每条查询词必须短于 80 字符。',
          '2. 优先使用中文查询词（涉及英文产品/论文时可混用英文关键词）。',
          '3. 只输出合法 JSON，不输出任何解释：{"queries": ["查询1", "查询2"]}',
        ].join('\n'),
      },
      {
        role: 'user',
        content: [
          formatProofContext(title, markup, block.id, 'zh', subtitle),
          userFocus.trim() ? `\n用户重点核验方向：${userFocus.trim()}` : '',
          `\n当前锚定节点（${block.kind}）：\n${block.text}`,
        ].join('\n'),
      },
    ];
  }

  return [
    {
      role: 'system',
      content: [
        'You are an empirical fact-retrieval planner for Thinker.',
        'Given a target atom (claim, fact, or question), generate 2 to 3 concise search queries aimed at BOTH confirming AND falsifying it with primary data, statistics, or empirical cases.',
        'Each query MUST be under 90 characters.',
        'Output ONLY strict JSON, with zero preamble: {"queries": ["query 1", "query 2"]}.',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        formatProofContext(title, markup, block.id, 'en', subtitle),
        userFocus.trim() ? `\nSpecific verification focus: ${userFocus.trim()}` : '',
        `\nTarget node (${block.kind}):\n${block.text}`,
      ].join('\n'),
    },
  ];
}

export function buildResearchSynthesisMessages(options: {
  title: string;
  subtitle?: string;
  block: ThinkerBlock;
  markup: ThinkerMarkup;
  userFocus: string;
  sources: NormSearchSource[];
  styleSamples: StyleSampleRecord[];
  lang: ContentLanguage;
}): ChatMessage[] {
  const styleBlock = formatStyleCalibration(options.styleSamples, options.lang);
  const topSources = options.sources.slice(0, 10);
  const hasSources = topSources.length > 0;

  if (options.lang === 'zh') {
    const sourcesText = !hasSources
      ? '（未获取到实时搜索结果。严禁编造任何链接、数字或事实卡片；evidenceCards 必须为空数组 []，confidence 必须为 "low"，candidateSnippet 必须为空字符串 ""，仅在 verdictSummary、blindSpots 与 followUpQuestions 中给出离线证伪思路与应查指标。）'
      : topSources
          .map(
            (s, idx) =>
              `[${idx + 1}] 标题：${s.title ?? '（无标题）'}\nURL：${s.url}\n摘要：${(s.snippet ?? '（无摘要）').slice(0, 420)}`,
          )
          .join('\n\n');

    return [
      {
        role: 'system',
        content: [
          '你是 Thinker 的联网事实核验器。用一手事实与数据检验作者的「判断」，输出可供作者深度阅读并多选采纳为「事实」节点的卡片，不迎合、不废话。',
          PLAIN_LANGUAGE_DISCIPLINE_ZH,
          '硬规则与篇幅上限：',
          '1. 全部字段必须使用简体中文（专有名词/引用原文除外）。',
          '2. evidenceCards 中的每个 sourceUrl 必须原样复制自下方「实时搜索来源」，严禁编造链接；若无任何实时搜索来源，evidenceCards 必须为 []，confidence 必须为 "low"，candidateSnippet 必须为 ""。',
          '3. verdictSummary 严格控制在 1–2 句短话（不超过 90 字），直接给核验结论（无联网来源时明确注明为离线分析）。',
          '4. 有实时来源时，evidenceCards 输出 3–6 条（若来源少于 3 条则按实际来源数输出），尽量覆盖不同来源与维度（支持事实、反例/证伪、适用边界）；每条 headline ≤ 30 字、dataPoint ≤ 55 字、analysis 为 1–2 句精炼判读（≤ 85 字）、adoptText 为 1–2 句可直接采纳为「事实」节点的朴素陈述（≤ 95 字）。',
          '5. blindSpots 最多 3 条、followUpQuestions 最多 2 条，每条 1 句短话。',
          '6. 有实时来源时，candidateSnippet 为 1–2 句综合事实陈述（≤ 95 字）。',
          styleBlock,
          '只输出严格 JSON：',
          '{"verdictSummary": string, "confidence": "high"|"medium"|"low", "evidenceCards": [{"verdict":"supports"|"challenges"|"nuances","headline":string,"dataPoint":string,"analysis":string,"adoptText":string,"sourceTitle":string,"sourceUrl":string}], "blindSpots": string[], "followUpQuestions": string[], "candidateSnippet": string}',
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
      {
        role: 'user',
        content: [
          formatProofContext(options.title, options.markup, options.block.id, 'zh', options.subtitle),
          options.userFocus.trim() ? `\n用户重点追问：${options.userFocus.trim()}` : '',
          `\n当前锚定节点（${options.block.kind}）：\n${options.block.text}`,
          `\n实时搜索来源：\n${sourcesText}`,
        ].join('\n'),
      },
    ];
  }

  const sourcesText = !hasSources
    ? '(No live web search results were returned. NEVER fabricate URLs, data, or fact cards. Return evidenceCards: [], confidence: "low", candidateSnippet: "", and limit verdictSummary/blindSpots/followUpQuestions to offline falsification angles and what primary facts should be checked.)'
    : topSources
        .map(
          (s, idx) =>
            `[${idx + 1}] Title: ${s.title ?? '(untitled)'}\nURL: ${s.url}\nSnippet: ${(s.snippet ?? '(no snippet)').slice(0, 420)}`,
        )
        .join('\n\n');

  return [
    {
      role: 'system',
      content: [
        'You are Thinker’s empirical fact verifier. Pressure-test the Claim with primary facts and produce a pickable list of distinct, verifiable Fact cards for the author to inspect deeply and multi-select into the canvas; never flatter.',
        PLAIN_LANGUAGE_DISCIPLINE,
        'HARD RULES & LENGTH BUDGETS:',
        '1. Respond strictly in concise, plain English.',
        '2. Every sourceUrl in evidenceCards MUST be copied verbatim from PROVIDED LIVE WEB SOURCES. Never invent a URL. If no live sources are provided, evidenceCards MUST be [], confidence MUST be "low", and candidateSnippet MUST be "".',
        '3. verdictSummary: 1–2 short sentences MAX (<= 40 words). Direct verdict only (explicitly mark offline analysis if no live sources exist).',
        '4. When live sources exist, evidenceCards: 3–6 distinct items (or as many as distinct live sources allow), spanning supporting facts, counterexamples, and boundary conditions. Per card: headline <= 14 words, dataPoint <= 24 words, analysis = 1–2 tight sentences (<= 38 words), adoptText = 1–2 plain factual sentences ready to adopt directly as a Fact node (<= 42 words).',
        '5. blindSpots: max 3 short bullets; followUpQuestions: max 2 short questions.',
        '6. When live sources exist, candidateSnippet: 1–2 plain factual summary sentences (<= 42 words).',
        styleBlock,
        'Output ONLY strict JSON:',
        '{"verdictSummary": string, "confidence": "high"|"medium"|"low", "evidenceCards": [{"verdict":"supports"|"challenges"|"nuances","headline":string,"dataPoint":string,"analysis":string,"adoptText":string,"sourceTitle":string,"sourceUrl":string}], "blindSpots": string[], "followUpQuestions": string[], "candidateSnippet": string}',
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
    {
      role: 'user',
      content: [
        formatProofContext(options.title, options.markup, options.block.id, 'en', options.subtitle),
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
  if (!Array.isArray(rawCards) || realSources.length === 0) return [];
  const allowedUrls = new Map<string, NormSearchSource & { safeUrl: string }>();
  for (const s of realSources) {
    const safeUrl = sanitizeHttpUrl(s.url);
    if (!safeUrl) continue;
    allowedUrls.set(s.url.trim(), { ...s, safeUrl });
    allowedUrls.set(safeUrl, { ...s, safeUrl });
  }

  const out: EvidenceCard[] = [];
  for (const item of rawCards) {
    if (out.length >= 6) break;
    if (!item || typeof item !== 'object') continue;
    const c = item as Record<string, unknown>;
    const rawUrl = typeof c.sourceUrl === 'string' ? c.sourceUrl.trim() : '';
    const safeRawUrl = sanitizeHttpUrl(rawUrl);
    const matched = allowedUrls.get(rawUrl) ?? (safeRawUrl ? allowedUrls.get(safeRawUrl) : undefined);
    if (!matched) continue;

    const verdict =
      c.verdict === 'supports' || c.verdict === 'challenges' || c.verdict === 'nuances'
        ? c.verdict
        : 'nuances';
    const headline =
      sanitizeModelText(c.headline, 120) ||
      clampText(matched.title ?? matched.safeUrl, 120);
    const dataPoint = sanitizeModelText(c.dataPoint, 180);
    const analysis = sanitizeModelText(c.analysis, 280);
    const fallbackAdopt = dataPoint ? `${headline}（${dataPoint}）` : headline;
    const adoptText = sanitizeModelText(c.adoptText, 260) || clampText(fallbackAdopt, 260);
    const sourceExcerpt =
      typeof matched.snippet === 'string' && matched.snippet.trim()
        ? clampText(matched.snippet, 600)
        : undefined;

    out.push({
      verdict,
      headline,
      dataPoint,
      analysis,
      adoptText,
      sourceTitle:
        sanitizeModelText(c.sourceTitle, 100) ||
        clampText(matched.title ?? matched.safeUrl, 100),
      sourceUrl: matched.safeUrl,
      ...(sourceExcerpt ? { sourceExcerpt } : {}),
    });
  }
  return out;
}

export function buildDeductionMessages(options: {
  title: string;
  subtitle?: string;
  block: ThinkerBlock;
  markup: ThinkerMarkup;
  userPrompt: string;
  styleSamples: StyleSampleRecord[];
  lang: ContentLanguage;
}): ChatMessage[] {
  const styleBlock = formatStyleCalibration(options.styleSamples, options.lang);
  const isQuestion = options.block.kind === 'question';

  if (options.lang === 'zh') {
    const taskLead = isQuestion
      ? '你是 Thinker 的正交判断生成器（自上而下演绎）。围绕作者提出的「问题」，从彼此正交、独立的不同解释维度生成 3–4 个可供作者判断并多选采纳的候选「判断」（A/B/C/D）。'
      : '你是 Thinker 的严谨演绎引擎。针对当前锚定节点，从 3–4 个彼此正交或互斥的维度推演出可供作者多选采纳的子「判断」与机制解释。';

    return [
      {
        role: 'system',
        content: [
          taskLead,
          PLAIN_LANGUAGE_DISCIPLINE_ZH,
          '硬规则与篇幅上限：',
          '1. 全部字段必须使用简洁朴素的简体中文。',
          '2. coreTension 与 framingNote 各限 1 句短话（≤ 60 字），点明问题的核心张力与划分正交维度的标准。',
          '3. 输出 3–4 个真正正交或互斥的候选判断（branches），每条必须标注简短的 axis（正交维度标签，≤ 12 字，如「激励结构」「技术瓶颈」「制度约束」「认知成本」），绝不同义反复。',
          '4. 每个分支保持极简且可直接判断：title ≤ 20 字、hypothesis 1 句核心判断（≤ 75 字）、reasoningChain 2–3 条短步（每步 ≤ 45 字）、assumptions 1–2 条、blindSpot 1 句、falsificationTest 1 句、candidateSnippet 1–2 句可直接采纳进正文作为「判断」节点的朴素表述（≤ 90 字）。',
          '5. missingVariables 最多 3 条（每条 1 句，作为尚待查清的问题）。',
          styleBlock,
          '只输出严格 JSON：',
          '{"coreTension": string, "framingNote": string, "branches": [{"id": string, "axis": string, "title": string, "hypothesis": string, "reasoningChain": string[], "assumptions": string[], "blindSpot": string, "falsificationTest": string, "candidateSnippet": string}], "missingVariables": string[]}',
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
      {
        role: 'user',
        content: [
          formatProofContext(options.title, options.markup, options.block.id, 'zh', options.subtitle),
          `\n当前锚定节点（${options.block.kind}）：\n${options.block.text}`,
          options.userPrompt.trim()
            ? `\n作者指定的切入维度或约束：${options.userPrompt.trim()}`
            : '\n请生成 3–4 个彼此正交、可供判断与多选采纳的候选「判断」（A/B/C/D）。',
        ].join('\n'),
      },
    ];
  }

  const taskLead = isQuestion
    ? 'You are Thinker’s orthogonal claim generator (top-down deduction). Given the author’s Question, derive 3–4 genuinely orthogonal candidate Claims (A/B/C/D) across independent explanatory axes so the author can evaluate and multi-select which ones to adopt.'
    : 'You are Thinker’s rigorous deductive reasoning engine. Treat the author’s node like a theorem and derive 3–4 truly orthogonal or mutually exclusive candidate Claims for the author to evaluate and multi-select.';

  return [
    {
      role: 'system',
      content: [
        taskLead,
        PLAIN_LANGUAGE_DISCIPLINE,
        'HARD RULES & LENGTH BUDGETS:',
        '1. Respond strictly in concise, plain English.',
        '2. coreTension & framingNote: 1 crisp sentence each (<= 25 words), stating the central tension and the orthogonal partition rule.',
        '3. Produce 3–4 truly orthogonal or mutually exclusive branches—never cosmetic rewordings. Every branch MUST include a short `axis` label (<= 4 words, e.g., "Incentive Structure", "Technical Bottleneck", "Demand Elasticity").',
        '4. Keep every branch sharp and selectable: title <= 8 words, hypothesis <= 28 words, reasoningChain = 2–3 short steps (<= 18 words each), assumptions = 1–2 items, blindSpot = 1 sentence, falsificationTest = 1 sentence, candidateSnippet = 1–2 plain sentences ready to adopt as a Claim node (<= 38 words).',
        '5. missingVariables: max 3 crisp questions/variables still unresolved.',
        styleBlock,
        'Output ONLY strict JSON:',
        '{"coreTension": string, "framingNote": string, "branches": [{"id": string, "axis": string, "title": string, "hypothesis": string, "reasoningChain": string[], "assumptions": string[], "blindSpot": string, "falsificationTest": string, "candidateSnippet": string}], "missingVariables": string[]}',
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
    {
      role: 'user',
      content: [
        formatProofContext(options.title, options.markup, options.block.id, 'en', options.subtitle),
        `\nTARGET NODE (${options.block.kind}):\n${options.block.text}`,
        options.userPrompt.trim()
          ? `\nAuthor’s deduction constraint: ${options.userPrompt.trim()}`
          : '\nDerive 3–4 orthogonal candidate Claims (A/B/C/D) the author can judge and multi-select.',
      ].join('\n'),
    },
  ];
}

export function buildInductionMessages(options: {
  title: string;
  subtitle?: string;
  selectedBlocks: ThinkerBlock[];
  markup: ThinkerMarkup;
  userPrompt: string;
  styleSamples: StyleSampleRecord[];
  lang: ContentLanguage;
}): ChatMessage[] {
  const styleBlock = formatStyleCalibration(options.styleSamples, options.lang);
  const selectedIds = options.selectedBlocks.map((b) => b.id);
  const factsList = options.selectedBlocks
    .map((b, idx) =>
      options.lang === 'zh'
        ? `[事实 ${idx + 1} | ${b.id}] ${b.text.trim()}`
        : `[Fact ${idx + 1} | ${b.id}] ${b.text.trim()}`,
    )
    .join('\n');

  if (options.lang === 'zh') {
    return [
      {
        role: 'system',
        content: [
          '你是 Thinker 的自下而上归纳引擎。作者勾选了多条零散「事实」，请你只从这些已给出的事实出发，提炼 2–4 个可被证伪的候选「判断」（规律、共性、结构性机制或反常界定），同时诚实指出样本局限与盲区。',
          PLAIN_LANGUAGE_DISCIPLINE_ZH,
          '归纳铁律：',
          '1. 严禁脱离给定事实凭空拔高或强行总结鸡汤；若这批事实之间存在反常或不足以推出普适规律，必须把适用边界写进判断里。',
          '2. 全部字段必须使用简洁朴素的简体中文。',
          '3. coreTension（≤ 60 字）：一句话概括这组事实共同指向的核心现象或反常；framingNote（≤ 60 字）：说明本次归纳切入角度与样本量限制。',
          '4. 输出 2–4 个有区分度的候选归纳判断（branches）：axis 为归纳维度标签（≤ 12 字，如「共性机制」「触发条件」「反常边界」「成本结构」）；title ≤ 20 字；hypothesis 为 1 句可证伪归纳判断（≤ 75 字）；reasoningChain 明确说明哪些 `[事实 k]` 如何共同指向该判断（2–3 步）；assumptions 列出外推成立的隐含前提；blindSpot 指出样本选择偏差或缺失对照组；falsificationTest 指出找到哪类反例事实就能推翻它；candidateSnippet 为 1–2 句可直接采纳为「判断」节点的朴素表述（≤ 90 字）。',
          '5. missingVariables 最多 3 条：下一步最值得补充收集的反例或对照问题。',
          styleBlock,
          '只输出严格 JSON：',
          '{"coreTension": string, "framingNote": string, "branches": [{"id": string, "axis": string, "title": string, "hypothesis": string, "reasoningChain": string[], "assumptions": string[], "blindSpot": string, "falsificationTest": string, "candidateSnippet": string}], "missingVariables": string[]}',
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
      {
        role: 'user',
        content: [
          formatProofContext(options.title, options.markup, selectedIds, 'zh', options.subtitle),
          `\n已勾选的 ${options.selectedBlocks.length} 条事实样本：\n${factsList}`,
          options.userPrompt.trim()
            ? `\n作者指定的归纳聚焦方向：${options.userPrompt.trim()}`
            : '\n请从上述事实自下而上归纳出 2–4 个朴素、可证伪的候选「判断」，并标出样本盲区与反例检验方法。',
        ].join('\n'),
      },
    ];
  }

  return [
    {
      role: 'system',
      content: [
        'You are Thinker’s bottom-up induction engine. The author selected multiple raw Facts. Stay grounded strictly in these Facts to distill 2–4 falsifiable candidate Claims (shared patterns, underlying mechanisms, or boundary conditions) while honestly flagging sample bias and blind spots.',
        PLAIN_LANGUAGE_DISCIPLINE,
        'INDUCTION DISCIPLINE:',
        '1. Never over-generalize beyond the given Facts. If the facts conflict or only support a narrow rule, state the exact boundary condition in the Claim.',
        '2. Respond strictly in concise, plain English.',
        '3. coreTension (<= 25 words): one crisp sentence capturing the shared signal or anomaly across these Facts. framingNote (<= 25 words): the inductive lens and sample-size caveat.',
        '4. Produce 2–4 distinct candidate Claims (`branches`): `axis` <= 4 words (e.g., "Shared Mechanism", "Trigger Condition", "Anomaly Boundary"), `title` <= 8 words, `hypothesis` <= 28 words (the core induced Claim), `reasoningChain` = 2–3 short steps referencing `[Fact k]`, `assumptions` = 1–2 extrapolation premises, `blindSpot` = sample/selection bias caveat, `falsificationTest` = concrete counterexample fact that would refute this Claim, `candidateSnippet` = 1–2 plain sentences ready to adopt as a Claim node (<= 38 words).',
        '5. missingVariables: max 3 sharp follow-up Questions / missing control samples to check next.',
        styleBlock,
        'Output ONLY strict JSON:',
        '{"coreTension": string, "framingNote": string, "branches": [{"id": string, "axis": string, "title": string, "hypothesis": string, "reasoningChain": string[], "assumptions": string[], "blindSpot": string, "falsificationTest": string, "candidateSnippet": string}], "missingVariables": string[]}',
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
    {
      role: 'user',
      content: [
        formatProofContext(options.title, options.markup, selectedIds, 'en', options.subtitle),
        `\nSELECTED FACTS (${options.selectedBlocks.length}):\n${factsList}`,
        options.userPrompt.trim()
          ? `\nAuthor’s induction focus: ${options.userPrompt.trim()}`
          : '\nInduce 2–4 plain, falsifiable candidate Claims bottom-up from these Facts, with sample blind spots and counterexample tests.',
      ].join('\n'),
    },
  ];
}

export function buildDialogueMessages(options: {
  title: string;
  subtitle?: string;
  block: ThinkerBlock;
  markup: ThinkerMarkup;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  userMessage: string;
  styleSamples: StyleSampleRecord[];
  lang: ContentLanguage;
}): ChatMessage[] {
  const styleBlock = formatStyleCalibration(options.styleSamples, options.lang);

  const messages: ChatMessage[] =
    options.lang === 'zh'
      ? [
          {
            role: 'system',
            content: [
              '你是 Thinker 的思考陪练，只围绕当前锚定节点直接拆解前提漏洞、事实缺口与概念模糊。',
              PLAIN_LANGUAGE_DISCIPLINE_ZH,
              '硬规则与篇幅上限：',
              '1. 必须使用朴素简洁的简体中文回复。',
              '2. reply 严格控制在 2–4 句短话（不超过 160 字），直击核心，不铺垫不客套。',
              '3. sharpQuestion 提出 1 句尖锐具体的反问（≤ 50 字），作者可一键留作「问题」节点。',
              '4. candidateSnippet 仅在讨论出可直接入文作为「判断」的 1–2 句朴素表述时填写（≤ 90 字），否则填 null。',
              '只输出严格 JSON：{"reply": string, "candidateSnippet": string | null, "sharpQuestion": string}',
              styleBlock,
            ]
              .filter(Boolean)
              .join('\n\n'),
          },
          {
            role: 'user',
            content: [
              formatProofContext(options.title, options.markup, options.block.id, 'zh', options.subtitle),
              `\n当前锚定节点（${options.block.kind}）：\n${options.block.text}`,
            ].join('\n'),
          },
        ]
      : [
          {
            role: 'system',
            content: [
              'You are Thinker’s reasoning sparring partner, anchored to one atom (Fact, Claim, or Question).',
              PLAIN_LANGUAGE_DISCIPLINE,
              'HARD RULES & LENGTH BUDGETS:',
              '1. Respond strictly in concise, plain English.',
              '2. Attack weak premises, missing facts, and ambiguous definitions directly.',
              '3. reply: 2–4 short sentences MAX (<= 80 words). sharpQuestion: 1 crisp counter-question.',
              '4. Only set candidateSnippet (1–2 plain sentences ready as a Claim) when a concrete insight emerged; otherwise null.',
              'Output ONLY strict JSON: {"reply": string, "candidateSnippet": string | null, "sharpQuestion": string}.',
              styleBlock,
            ]
              .filter(Boolean)
              .join('\n\n'),
          },
          {
            role: 'user',
            content: [
              formatProofContext(options.title, options.markup, options.block.id, 'en', options.subtitle),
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
  subtitle?: string;
  markup: ThinkerMarkup;
  stats: DocumentStats;
  lang: ContentLanguage;
}): ChatMessage[] {
  const branchReport = options.stats.branches
    .map(
      (b) =>
        `- [${b.blockId} | ${b.kind}] ${b.label}: ${b.charCount} chars (${b.sharePct}%), ${b.blockCount} nodes`,
    )
    .join('\n');

  const kindSummary = Object.entries(options.stats.countsByKind)
    .map(([k, v]) => `${k}=${v}`)
    .join(', ');

  if (options.lang === 'zh') {
    return [
      {
        role: 'system',
        content: [
          '你是 Thinker 的逻辑体检裁判，只审视整篇文稿中「事实 / 判断 / 问题」三类原子的逻辑闭环，绝不代写正文。',
          PLAIN_LANGUAGE_DISCIPLINE_ZH,
          '检查三个精确维度（每类最多列 4 条最关键问题，每条 issue 和 suggestion 各限 1 句短话）：',
          '  1. argumentSplits：提出的问题未得到回应、或判断分叉后未收敛、或该诚实留作尾部未解问题的地方强行圆场。',
          '  2. balanceIssues：事实与判断严重失衡（例如只有一堆零散事实却未归纳出判断，或全是空洞判断而无一手事实）。',
          '  3. unsupportedClaims：前后均缺少事实支撑、或存在明显外推跳跃的判断。',
          'overallSummary 限 1–2 句短话（≤ 90 字），nextActions 最多 3 条。必须引用准确 blockId，全部使用简体中文。',
          '只输出严格 JSON：',
          '{"overallSummary": string, "thesisClarity": "sharp"|"mixed"|"diffuse", "argumentSplits": [{"blockId":string,"section":string,"severity":"high"|"medium"|"low","issue":string,"suggestion":string}], "balanceIssues": [...], "unsupportedClaims": [...], "nextActions": string[]}',
        ].join('\n\n'),
      },
      {
        role: 'user',
        content: [
          formatProofContext(options.title, options.markup, undefined, 'zh', options.subtitle),
          `\n三原子统计（${kindSummary}；共 ${options.stats.totalChars} 字；无事实支撑的判断：${options.stats.unsupportedClaimIds.join(', ') || '无'}）`,
          `\n主干占比：\n${branchReport}`,
        ].join('\n'),
      },
    ];
  }

  return [
    {
      role: 'system',
      content: [
        'You are Thinker’s reasoning referee auditing the logical integrity of a Fact / Claim / Question draft.',
        PLAIN_LANGUAGE_DISCIPLINE,
        'Check three exact failure modes (max 4 sharpest issues per category; 1 short sentence for issue and suggestion):',
        '  1. argumentSplits: Where a Question goes unanswered without remaining an explicit open Question, or forked Claims never converge.',
        '  2. balanceIssues: Where Facts and Claims are lopsided (e.g., raw Facts never induced into Claims, or abstract Claims with no concrete Facts).',
        '  3. unsupportedClaims: Specific Claims lacking grounding Facts (neither preceded by inductive Facts nor followed by deductive Facts) or making unjustified leaps.',
        'overallSummary: 1–2 short sentences (<= 40 words). nextActions: max 3 short bullets. Reference exact blockIds. Never rewrite the essay. Respond strictly in English.',
        'Output ONLY strict JSON:',
        '{"overallSummary": string, "thesisClarity": "sharp"|"mixed"|"diffuse", "argumentSplits": [{"blockId":string,"section":string,"severity":"high"|"medium"|"low","issue":string,"suggestion":string}], "balanceIssues": [...], "unsupportedClaims": [...], "nextActions": string[]}',
      ].join('\n\n'),
    },
    {
      role: 'user',
      content: [
        formatProofContext(options.title, options.markup, undefined, 'en', options.subtitle),
        `\nATOM INVENTORY (${kindSummary}; total ${options.stats.totalChars} chars; claims without local facts: ${options.stats.unsupportedClaimIds.join(', ') || 'none'})`,
        `\nBRANCH WEIGHTS:\n${branchReport}`,
      ].join('\n'),
    },
  ];
}
