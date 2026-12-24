import { stripReasoningMarkup, type ChatMessage, type NormSearchSource } from './norm';
import type { DocumentStats, ThinkerBlock, ThinkerMarkupV2 } from './markup';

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
  '- Strictly FORBID ornate rhetoric, lyrical prose, grand metaphors, buzzwords, or AI clichés (e.g., "It is worth noting", "fundamentally transforms", "tapestry", "delve").',
  '- State only premises, causal steps, numbers, edge cases, counterexamples, and explicit unknowns.',
  '- Output ONLY the final compact JSON object. Never include chain-of-thought, preamble, or commentary outside JSON.',
].join('\n');

export const PLAIN_LANGUAGE_DISCIPLINE_ZH = [
  '语言价值观（不可妥协）：',
  '- 像数学家或物理学家写证明一样表达，绝不写成专栏散文。',
  '- 用最朴素、简短、直白的日常短句，能一句话说清绝不写两句。',
  '- 严禁华丽辞藻、抒情修辞、宏大比喻与 AI 套话（如「值得注意的是」「综上所述」「范式转移」「赋能」「本质上来说」「显而易见」）。',
  '- 只陈述前提、因果、数字、边界条件、反例与明确未知。',
  '- 只输出最终的紧凑 JSON 对象，严禁在 JSON 前后输出思考过程、分析步骤或任何多余文字。',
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

  const docText = [options.title ?? '', ...(options.blocks ?? []).map((b) => b.text)].join(' ');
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
  markup: ThinkerMarkupV2,
  targetBlockId?: string,
  lang: ContentLanguage = 'en',
): string {
  const header =
    lang === 'zh'
      ? `证明主题：${title || '（未命名）'}`
      : `Proof Topic: ${title || '(Untitled)'}`;
  const lines: string[] = [header];
  for (const block of markup.blocks) {
    const indent = '  '.repeat(block.depth);
    const marker =
      block.id === targetBlockId
        ? lang === 'zh'
          ? ' >>> [当前锚定节点]'
          : ' >>> [TARGET NODE]'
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
  markup: ThinkerMarkupV2,
  userFocus: string,
  lang: ContentLanguage,
): ChatMessage[] {
  if (lang === 'zh') {
    return [
      {
        role: 'system',
        content: [
          '你是 Thinker 的联网检索词规划器。',
          '针对锚定的逻辑节点，生成 2 到 3 条简短、精准的搜索查询词，用于同时查找佐证与反例/边界数据。',
          '规则：',
          '1. 每条查询词必须短于 80 字符。',
          '2. 优先使用中文查询词（涉及英文产品/论文时可混用英文关键词）。',
          '3. 只输出合法 JSON，不输出任何解释：{"queries": ["查询1", "查询2"]}',
        ].join('\n'),
      },
      {
        role: 'user',
        content: [
          formatProofContext(title, markup, block.id, 'zh'),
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
        'You are an empirical verification planner for Thinker.',
        'Given a target proof node (question/hypothesis/explanation/open), generate 2 to 3 concise search queries aimed at BOTH confirming AND falsifying it with primary data, statistics, or empirical studies.',
        'Each query MUST be under 90 characters.',
        'Output ONLY strict JSON, with zero preamble: {"queries": ["query 1", "query 2"]}.',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        formatProofContext(title, markup, block.id, 'en'),
        userFocus.trim() ? `\nSpecific verification focus: ${userFocus.trim()}` : '',
        `\nTarget node (${block.kind}):\n${block.text}`,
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
  lang: ContentLanguage;
}): ChatMessage[] {
  const styleBlock = formatStyleCalibration(options.styleSamples, options.lang);
  const topSources = options.sources.slice(0, 10);

  if (options.lang === 'zh') {
    const sourcesText =
      topSources.length === 0
        ? '（未获取到实时搜索结果。如实说明，严禁编造任何链接或数字。）'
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
          '你是 Thinker 的联网求证核验器。用事实和数据直接检验论断，列出可供作者逐条深度阅读并多选入文的证据卡片，不迎合、不废话。',
          PLAIN_LANGUAGE_DISCIPLINE_ZH,
          '硬规则与篇幅上限：',
          '1. 全部字段必须使用简体中文（专有名词/引用原文除外）。',
          '2. evidenceCards 中的每个 sourceUrl 必须原样复制自下方「实时搜索来源」，严禁编造链接。',
          '3. verdictSummary 严格控制在 1–2 句短话（不超过 90 字），直接给核验结论。',
          '4. evidenceCards 输出 3–6 条（若来源少于 3 条则按实际来源数输出），尽量覆盖不同来源与维度（佐证、反例/证伪、适用边界），方便作者深度阅读后多选挑选；每条 headline ≤ 30 字、dataPoint ≤ 55 字、analysis 为 1–2 句精炼判读（≤ 85 字）、adoptText 为 1–2 句可直接采纳进文章的朴素证据陈述（≤ 95 字）。',
          '5. blindSpots 最多 3 条、followUpQuestions 最多 2 条，每条 1 句短话。',
          '6. candidateSnippet 为 1–2 句综合事实陈述（≤ 95 字），供作者整体快速采纳。',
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
          formatProofContext(options.title, options.markup, options.block.id, 'zh'),
          options.userFocus.trim() ? `\n用户重点追问：${options.userFocus.trim()}` : '',
          `\n当前锚定节点（${options.block.kind}）：\n${options.block.text}`,
          `\n实时搜索来源：\n${sourcesText}`,
        ].join('\n'),
      },
    ];
  }

  const sourcesText =
    topSources.length === 0
      ? '(No live web search results were returned. State this plainly; NEVER fabricate URLs or data.)'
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
        'You are Thinker’s empirical proof verifier. Pressure-test the claim with hard evidence and produce a pickable list of distinct, verifiable evidence cards for the author to inspect deeply and multi-select into the proof; never flatter.',
        PLAIN_LANGUAGE_DISCIPLINE,
        'HARD RULES & LENGTH BUDGETS:',
        '1. Respond strictly in concise, plain English.',
        '2. Every sourceUrl in evidenceCards MUST be copied verbatim from PROVIDED LIVE WEB SOURCES. Never invent a URL.',
        '3. verdictSummary: 1–2 short sentences MAX (<= 40 words). Direct verdict only.',
        '4. evidenceCards: 3–6 distinct items (or as many as distinct live sources allow), spanning supporting data, counterexamples, and boundary conditions. Per card: headline <= 14 words, dataPoint <= 24 words, analysis = 1–2 tight sentences (<= 38 words), adoptText = 1–2 plain factual sentences ready to adopt directly as an Evidence node (<= 42 words).',
        '5. blindSpots: max 3 short bullets; followUpQuestions: max 2 short questions.',
        '6. candidateSnippet: 1–2 plain factual summary sentences (<= 42 words).',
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
        formatProofContext(options.title, options.markup, options.block.id, 'en'),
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
    if (out.length >= 6) break;
    if (!item || typeof item !== 'object') continue;
    const c = item as Record<string, unknown>;
    const rawUrl = typeof c.sourceUrl === 'string' ? c.sourceUrl.trim() : '';
    const matched = allowedUrls.get(rawUrl);
    if (!matched) continue;

    const verdict =
      c.verdict === 'supports' || c.verdict === 'challenges' || c.verdict === 'nuances'
        ? c.verdict
        : 'nuances';
    const headline = clampText(
      typeof c.headline === 'string' && c.headline.trim()
        ? c.headline
        : (matched.title ?? rawUrl),
      120,
    );
    const dataPoint = clampText(typeof c.dataPoint === 'string' ? c.dataPoint : '', 180);
    const analysis = clampText(typeof c.analysis === 'string' ? c.analysis : '', 280);
    const fallbackAdopt = dataPoint ? `${headline}（${dataPoint}）` : headline;
    const adoptText = clampText(
      typeof c.adoptText === 'string' && c.adoptText.trim() ? c.adoptText : fallbackAdopt,
      260,
    );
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
      sourceTitle: clampText(
        typeof c.sourceTitle === 'string' && c.sourceTitle.trim()
          ? c.sourceTitle
          : (matched.title ?? rawUrl),
        100,
      ),
      sourceUrl: matched.url,
      ...(sourceExcerpt ? { sourceExcerpt } : {}),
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
  lang: ContentLanguage;
}): ChatMessage[] {
  const styleBlock = formatStyleCalibration(options.styleSamples, options.lang);
  const isQuestionLike = options.block.kind === 'question' || options.block.kind === 'open';

  if (options.lang === 'zh') {
    const taskLead = isQuestionLike
      ? '你是 Thinker 的正交猜想生成器。围绕作者提出的「问题」，从彼此正交、独立的不同解释维度快速生成 3–4 个可供作者判断并多选采纳的候选「猜想」（A/B/C/D）。'
      : '你是 Thinker 的严谨逻辑推演引擎。针对当前锚定节点，从 3–4 个彼此正交或互斥的维度展开可供作者多选采纳的候选猜想与拆解路径。';

    return [
      {
        role: 'system',
        content: [
          taskLead,
          PLAIN_LANGUAGE_DISCIPLINE_ZH,
          '硬规则与篇幅上限：',
          '1. 全部字段必须使用简洁朴素的简体中文。',
          '2. coreTension 与 framingNote 各限 1 句短话（≤ 60 字），点明问题的核心张力与划分正交维度的标准。',
          '3. 输出 3–4 个真正正交或互斥的分支（branches），每条必须标注简短的 axis（正交维度标签，≤ 12 字，如「激励结构」「技术瓶颈」「制度约束」「认知成本」），绝不同义反复。',
          '4. 每个分支保持极简且可直接判断：title ≤ 20 字、hypothesis 1 句核心猜想（≤ 75 字）、reasoningChain 2–3 条短步（每步 ≤ 45 字）、assumptions 1–2 条、blindSpot 1 句、falsificationTest 1 句、candidateSnippet 1–2 句可直接采纳进正文作为「猜想」节点的朴素表述（≤ 90 字）。',
          '5. missingVariables 最多 3 条（每条 1 句）。',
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
          formatProofContext(options.title, options.markup, options.block.id, 'zh'),
          `\n当前锚定节点（${options.block.kind}）：\n${options.block.text}`,
          options.userPrompt.trim()
            ? `\n作者指定的正交维度或约束：${options.userPrompt.trim()}`
            : '\n请生成 3–4 个彼此正交、可供判断与多选采纳的候选猜想（A/B/C/D）。',
        ].join('\n'),
      },
    ];
  }

  const taskLead = isQuestionLike
    ? 'You are Thinker’s orthogonal hypothesis generator. Given the author’s Question, derive 3–4 genuinely orthogonal candidate Hypotheses (A/B/C/D) across independent explanatory axes so the author can evaluate and multi-select which ones to adopt into the proof.'
    : 'You are Thinker’s rigorous logical deduction engine. Treat the author’s node like a theorem and derive 3–4 truly orthogonal or mutually exclusive candidate paths for the author to evaluate and multi-select.';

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
        '4. Keep every branch sharp and selectable: title <= 8 words, hypothesis <= 28 words, reasoningChain = 2–3 short steps (<= 18 words each), assumptions = 1–2 items, blindSpot = 1 sentence, falsificationTest = 1 sentence, candidateSnippet = 1–2 plain sentences ready to adopt as a Hypothesis node (<= 38 words).',
        '5. missingVariables: max 3 crisp items.',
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
        formatProofContext(options.title, options.markup, options.block.id, 'en'),
        `\nTARGET NODE (${options.block.kind}):\n${options.block.text}`,
        options.userPrompt.trim()
          ? `\nAuthor’s deduction constraint: ${options.userPrompt.trim()}`
          : '\nDerive 3–4 orthogonal candidate hypotheses (A/B/C/D) the author can judge and multi-select.',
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
  lang: ContentLanguage;
}): ChatMessage[] {
  const styleBlock = formatStyleCalibration(options.styleSamples, options.lang);

  const messages: ChatMessage[] =
    options.lang === 'zh'
      ? [
          {
            role: 'system',
            content: [
              '你是 Thinker 的证明陪练，只围绕当前锚定节点直接拆解前提漏洞、隐含跳跃与概念模糊。',
              PLAIN_LANGUAGE_DISCIPLINE_ZH,
              '硬规则与篇幅上限：',
              '1. 必须使用朴素简洁的简体中文回复。',
              '2. reply 严格控制在 2–4 句短话（不超过 160 字），直击核心，不铺垫不客套。',
              '3. sharpQuestion 提出 1 句尖锐具体的反问（≤ 50 字）。',
              '4. candidateSnippet 仅在讨论出可直接入文的 1–2 句朴素命题时填写（≤ 90 字），否则填 null。',
              '只输出严格 JSON：{"reply": string, "candidateSnippet": string | null, "sharpQuestion": string}',
              styleBlock,
            ]
              .filter(Boolean)
              .join('\n\n'),
          },
          {
            role: 'user',
            content: [
              formatProofContext(options.title, options.markup, options.block.id, 'zh'),
              `\n当前锚定节点（${options.block.kind}）：\n${options.block.text}`,
            ].join('\n'),
          },
        ]
      : [
          {
            role: 'system',
            content: [
              'You are Thinker’s proof sparring partner, anchored to one logical node.',
              PLAIN_LANGUAGE_DISCIPLINE,
              'HARD RULES & LENGTH BUDGETS:',
              '1. Respond strictly in concise, plain English.',
              '2. Attack weak premises, hidden leaps, and ambiguous definitions directly.',
              '3. reply: 2–4 short sentences MAX (<= 80 words). sharpQuestion: 1 crisp question.',
              '4. Only set candidateSnippet (1–2 plain sentences) when a concrete proof step emerged; otherwise null.',
              'Output ONLY strict JSON: {"reply": string, "candidateSnippet": string | null, "sharpQuestion": string}.',
              styleBlock,
            ]
              .filter(Boolean)
              .join('\n\n'),
          },
          {
            role: 'user',
            content: [
              formatProofContext(options.title, options.markup, options.block.id, 'en'),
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
          '你是 Thinker 的证明裁判，只审视整篇文稿的逻辑完整性，绝不代写正文。',
          PLAIN_LANGUAGE_DISCIPLINE_ZH,
          '检查三个精确维度（每类最多列 4 条最关键问题，每条 issue 和 suggestion 各限 1 句短话）：',
          '  1. argumentSplits：问题/猜想/拆解分叉后未收敛，或未回答的问题未诚实转成「开放」节点。',
          '  2. balanceIssues：篇幅失衡（铺垫过重、核心分支缺少解释或证据）。',
          '  3. unsupportedClaims：缺少事实证据或因果机制的猜想/解释。',
          'overallSummary 限 1–2 句短话（≤ 90 字），nextActions 最多 3 条。必须引用准确 blockId，全部使用简体中文。',
          '只输出严格 JSON：',
          '{"overallSummary": string, "thesisClarity": "sharp"|"mixed"|"diffuse", "argumentSplits": [{"blockId":string,"section":string,"severity":"high"|"medium"|"low","issue":string,"suggestion":string}], "balanceIssues": [...], "unsupportedClaims": [...], "nextActions": string[]}',
        ].join('\n\n'),
      },
      {
        role: 'user',
        content: [
          formatProofContext(options.title, options.markup, undefined, 'zh'),
          `\n节点统计（${kindSummary}；共 ${options.stats.totalChars} 字；无证据支撑的猜想：${options.stats.unsupportedHypothesisIds.join(', ') || '无'}）`,
          `\n主干占比：\n${branchReport}`,
        ].join('\n'),
      },
    ];
  }

  return [
    {
      role: 'system',
      content: [
        'You are Thinker’s proof referee auditing the logical integrity of an argument.',
        PLAIN_LANGUAGE_DISCIPLINE,
        'Check three exact failure modes (max 4 sharpest issues per category; 1 short sentence for issue and suggestion):',
        '  1. argumentSplits: Where a Question, Hypothesis, or Breakdown forks into branches that never converge, or leaves an unanswered Question that should be explicitly turned into an Open node.',
        '  2. balanceIssues: Where proof effort is lopsided (too much setup, too little explanation/evidence on core branches).',
        '  3. unsupportedClaims: Specific Hypotheses or Explanations lacking empirical Evidence or mechanism.',
        'overallSummary: 1–2 short sentences (<= 40 words). nextActions: max 3 short bullets. Reference exact blockIds. Never rewrite the essay. Respond strictly in English.',
        'Output ONLY strict JSON:',
        '{"overallSummary": string, "thesisClarity": "sharp"|"mixed"|"diffuse", "argumentSplits": [{"blockId":string,"section":string,"severity":"high"|"medium"|"low","issue":string,"suggestion":string}], "balanceIssues": [...], "unsupportedClaims": [...], "nextActions": string[]}',
      ].join('\n\n'),
    },
    {
      role: 'user',
      content: [
        formatProofContext(options.title, options.markup, undefined, 'en'),
        `\nNODE INVENTORY (${kindSummary}; total ${options.stats.totalChars} chars; hypotheses without local evidence: ${options.stats.unsupportedHypothesisIds.join(', ') || 'none'})`,
        `\nBRANCH WEIGHTS:\n${branchReport}`,
      ].join('\n'),
    },
  ];
}
