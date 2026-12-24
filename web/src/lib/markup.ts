export type BlockKind =
  | 'question'
  | 'hypothesis'
  | 'breakdown'
  | 'explanation'
  | 'evidence'
  | 'open';

export type BlockDepth = 0 | 1 | 2;
export type BlockOrigin = 'human' | 'ai_adopted' | 'human_edited_ai';
export type WorkbenchKind = 'research' | 'deduction' | 'dialogue';

export const MAX_TITLE_CHARS = 200;
export const MAX_SUBTITLE_CHARS = 500;
export const MAX_BLOCKS = 600;
export const MAX_BLOCK_CHARS = 20_000;

export const BLOCK_KINDS: readonly BlockKind[] = [
  'question',
  'hypothesis',
  'breakdown',
  'explanation',
  'evidence',
  'open',
];

export interface Citation {
  title: string;
  url: string;
  snippet?: string;
}

export interface AiSourceMeta {
  originalText: string;
  workbenchKind: WorkbenchKind;
  adoptedAt: string;
  sources?: Citation[];
}

export interface ThinkerBlock {
  id: string;
  kind: BlockKind;
  depth: BlockDepth;
  text: string;
  origin: BlockOrigin;
  aiSource?: AiSourceMeta;
  updatedAt: string;
}

export interface ThinkerMarkupV2 {
  schema: 'thinker-markup/v2';
  blocks: ThinkerBlock[];
}

export type ThinkerMarkupV1 = ThinkerMarkupV2;

export interface ProofBranchWeight {
  label: string;
  kind: BlockKind;
  blockId: string;
  charCount: number;
  blockCount: number;
  sharePct: number;
}

export interface DocumentStats {
  totalBlocks: number;
  totalChars: number;
  humanChars: number;
  editedAiChars: number;
  aiChars: number;
  humanPct: number;
  editedAiPct: number;
  aiPct: number;
  countsByKind: Record<BlockKind, number>;
  unsupportedHypothesisIds: string[];
  branches: ProofBranchWeight[];
}

export function sanitizeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function hashBlockText(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  let h = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    h ^= normalized.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `h_${(h >>> 0).toString(16).padStart(8, '0')}_${normalized.length}`;
}

export function makeBlockId(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return `blk_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export function createHumanBlock(
  kind: BlockKind = 'explanation',
  text = '',
  depth: BlockDepth = 0,
): ThinkerBlock {
  return {
    id: makeBlockId(),
    kind,
    depth,
    text,
    origin: 'human',
    updatedAt: new Date().toISOString(),
  };
}

export function createAdoptedAiBlock(
  text: string,
  workbenchKind: WorkbenchKind,
  kind: BlockKind = 'evidence',
  depth: BlockDepth = 1,
  sources?: Citation[],
): ThinkerBlock {
  const now = new Date().toISOString();
  const safeSources = sources
    ? sources
        .map((s) => {
          const safeUrl = sanitizeHttpUrl(s.url);
          return safeUrl ? { ...s, url: safeUrl } : null;
        })
        .filter((s): s is Citation => s !== null)
    : [];
  return {
    id: makeBlockId(),
    kind,
    depth,
    text: text.trim(),
    origin: 'ai_adopted',
    aiSource: {
      originalText: text.trim(),
      workbenchKind,
      adoptedAt: now,
      ...(safeSources.length > 0 ? { sources: safeSources } : {}),
    },
    updatedAt: now,
  };
}

export function updateBlockTextWithProvenance(block: ThinkerBlock, nextText: string): ThinkerBlock {
  const now = new Date().toISOString();
  if (block.origin === 'human' || !block.aiSource) {
    return { ...block, text: nextText, origin: 'human', updatedAt: now };
  }
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
  const origNorm = norm(block.aiSource.originalText);
  const nextNorm = norm(nextText);
  if (nextNorm === origNorm) {
    return { ...block, text: nextText, origin: 'ai_adopted', updatedAt: now };
  }
  return { ...block, text: nextText, origin: 'human_edited_ai', updatedAt: now };
}

export function computeLocalStats(markup: ThinkerMarkupV2): DocumentStats {
  const countsByKind: Record<BlockKind, number> = {
    question: 0,
    hypothesis: 0,
    breakdown: 0,
    explanation: 0,
    evidence: 0,
    open: 0,
  };

  let humanChars = 0;
  let editedAiChars = 0;
  let aiChars = 0;

  for (const b of markup.blocks) {
    countsByKind[b.kind] += 1;
    const len = b.text.trim().length;
    if (b.origin === 'human') humanChars += len;
    else if (b.origin === 'human_edited_ai') editedAiChars += len;
    else aiChars += len;
  }

  const totalChars = humanChars + editedAiChars + aiChars;
  const pct = (n: number) => (totalChars === 0 ? 0 : Math.round((n / totalChars) * 100));

  const unsupportedHypothesisIds: string[] = [];
  for (let i = 0; i < markup.blocks.length; i += 1) {
    const b = markup.blocks[i];
    if (b.kind !== 'hypothesis' || !b.text.trim()) continue;
    let hasSupport = false;
    for (let j = i + 1; j < markup.blocks.length; j += 1) {
      const next = markup.blocks[j];
      if (next.depth < b.depth) break;
      if (
        next.depth === b.depth &&
        (next.kind === 'question' || next.kind === 'hypothesis' || next.kind === 'open')
      ) {
        break;
      }
      if (
        (next.kind === 'evidence' && next.text.trim().length > 0) ||
        (next.kind === 'explanation' &&
          next.depth > b.depth &&
          (next.aiSource?.sources?.length ?? 0) > 0)
      ) {
        hasSupport = true;
        break;
      }
    }
    if (!hasSupport) unsupportedHypothesisIds.push(b.id);
  }

  const branches: ProofBranchWeight[] = [];
  let current: ProofBranchWeight | null = null;
  for (const b of markup.blocks) {
    const len = b.text.trim().length;
    const startsBranch =
      b.depth === 0 && (b.kind === 'question' || b.kind === 'hypothesis' || b.kind === 'open');
    if (startsBranch) {
      current = {
        label: b.text.trim().slice(0, 48) || '(empty)',
        kind: b.kind,
        blockId: b.id,
        charCount: len,
        blockCount: 1,
        sharePct: 0,
      };
      branches.push(current);
    } else {
      if (!current) {
        current = {
          label: b.text.trim().slice(0, 48) || '(opening)',
          kind: b.kind,
          blockId: b.id,
          charCount: 0,
          blockCount: 0,
          sharePct: 0,
        };
        branches.push(current);
      }
      current.charCount += len;
      current.blockCount += 1;
    }
  }
  for (const branch of branches) {
    branch.sharePct = totalChars === 0 ? 0 : Math.round((branch.charCount / totalChars) * 100);
  }

  return {
    totalBlocks: markup.blocks.length,
    totalChars,
    humanChars,
    editedAiChars,
    aiChars,
    humanPct: pct(humanChars),
    editedAiPct: pct(editedAiChars),
    aiPct: pct(aiChars),
    countsByKind,
    unsupportedHypothesisIds,
    branches,
  };
}

export function exportCleanMarkdownLocal(
  title: string,
  subtitle: string,
  markup: ThinkerMarkupV2,
): string {
  const lines: string[] = [];
  const citations = new Map<string, { index: number; title: string; url: string }>();
  let nextCitationIndex = 1;

  if (title.trim()) lines.push(`# ${title.trim()}`, '');
  if (subtitle.trim()) lines.push(`> ${subtitle.trim()}`, '');

  for (const block of markup.blocks) {
    const body = block.text.trim();
    if (!body) continue;

    let citeSuffix = '';
    if (block.aiSource?.sources && block.aiSource.sources.length > 0) {
      const refs: string[] = [];
      for (const s of block.aiSource.sources) {
        const safeUrl = sanitizeHttpUrl(s.url);
        if (!safeUrl) continue;
        let entry = citations.get(safeUrl);
        if (!entry) {
          entry = {
            index: nextCitationIndex++,
            title: s.title?.trim() || safeUrl,
            url: safeUrl,
          };
          citations.set(safeUrl, entry);
        }
        refs.push(`[${entry.index}]`);
      }
      if (refs.length > 0) citeSuffix = ` ${refs.join(' ')}`;
    }

    const indent = '  '.repeat(block.depth);
    switch (block.kind) {
      case 'question':
        lines.push(
          block.depth === 0 ? `## ${body}${citeSuffix}` : `${indent}- **Q:** ${body}${citeSuffix}`,
          '',
        );
        break;
      case 'hypothesis':
        lines.push(
          block.depth === 0
            ? `**${body}**${citeSuffix}`
            : `${indent}- **${body}**${citeSuffix}`,
          '',
        );
        break;
      case 'breakdown':
        lines.push(
          block.depth === 0 ? `### ${body}${citeSuffix}` : `${indent}- ${body}${citeSuffix}`,
          '',
        );
        break;
      case 'explanation':
        lines.push(
          block.depth === 0 ? `${body}${citeSuffix}` : `${indent}- ${body}${citeSuffix}`,
          '',
        );
        break;
      case 'evidence':
        lines.push(
          block.depth === 0 ? `> ${body}${citeSuffix}` : `${indent}- ${body}${citeSuffix}`,
          '',
        );
        break;
      case 'open':
        lines.push(`${indent}> [Open] ${body}${citeSuffix}`, '');
        break;
    }
  }

  if (citations.size > 0) {
    lines.push('---', '');
    for (const c of citations.values()) {
      lines.push(`[${c.index}]: ${c.url} "${c.title.replace(/"/g, "'")}"`);
    }
    lines.push('');
  }

  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}

export function createStarterEssay(lang: 'zh' | 'en'): {
  title: string;
  subtitle: string;
  markup: ThinkerMarkupV2;
} {
  const now = new Date().toISOString();
  if (lang === 'en') {
    return {
      title: 'Why Reasoning Tools Should Look Like Proofs, Not Word Processors',
      subtitle: 'Scope: analytical writing aimed at truth-seeking, not literary prose.',
      markup: {
        schema: 'thinker-markup/v2',
        blocks: [
          {
            id: makeBlockId(),
            kind: 'question',
            depth: 0,
            text: 'Why do most AI-assisted documents read smoothly yet fail to survive basic scrutiny?',
            origin: 'human',
            updatedAt: now,
          },
          {
            id: makeBlockId(),
            kind: 'hypothesis',
            depth: 0,
            text: 'Heading/paragraph editors reward fluent phrasing over logical closure, and inline AI accelerates that failure.',
            origin: 'human',
            updatedAt: now,
          },
          {
            id: makeBlockId(),
            kind: 'breakdown',
            depth: 1,
            text: 'Split the failure into two parts: (1) unverified claims hide inside long paragraphs; (2) unanswered sub-questions get glossed over with transition sentences.',
            origin: 'human',
            updatedAt: now,
          },
          {
            id: makeBlockId(),
            kind: 'explanation',
            depth: 1,
            text: 'When every block must declare its logical role—Question, Hypothesis, Breakdown, Explanation, Evidence, or Open—a claim with zero evidence below it is immediately visible.',
            origin: 'human_edited_ai',
            aiSource: {
              originalText:
                'By structurally categorizing textual units into explicit argumentative primitives, writers are empowered to seamlessly diagnose evidentiary gaps across their manuscript.',
              workbenchKind: 'deduction',
              adoptedAt: now,
            },
            updatedAt: now,
          },
          {
            id: makeBlockId(),
            kind: 'evidence',
            depth: 1,
            text: 'Press ⌘⇧R on any Hypothesis above to fetch live empirical data via Norm web search and adopt grounded citations directly as Evidence nodes.',
            origin: 'ai_adopted',
            aiSource: {
              originalText:
                'Press ⌘⇧R on any Hypothesis above to fetch live empirical data via Norm web search and adopt grounded citations directly as Evidence nodes.',
              workbenchKind: 'research',
              adoptedAt: now,
            },
            updatedAt: now,
          },
          {
            id: makeBlockId(),
            kind: 'open',
            depth: 0,
            text: 'At what essay length does strict logical indentation stop helping and require a separate graph view?',
            origin: 'human',
            updatedAt: now,
          },
        ],
      },
    };
  }

  return {
    title: '为什么深度思考工具应该像做数学证明，而不是排版软件',
    subtitle: '边界：只讨论以求真和论证为目标的思考写作，不讨论文学散文。',
    markup: {
      schema: 'thinker-markup/v2',
      blocks: [
        {
          id: makeBlockId(),
          kind: 'question',
          depth: 0,
          text: '为什么用现有文档工具加 AI 插件写出来的文章，读起来很顺，细看却经不起推敲？',
          origin: 'human',
          updatedAt: now,
        },
        {
          id: makeBlockId(),
          kind: 'hypothesis',
          depth: 0,
          text: '传统「标题 + 正文」排版奖励修辞流畅而非逻辑闭合，行内 AI 续写把这种缺陷放大了。',
          origin: 'human',
          updatedAt: now,
        },
        {
          id: makeBlockId(),
          kind: 'breakdown',
          depth: 1,
          text: '具体拆成两个病灶：一是未经核验的判断藏在长段文字里看不见；二是没想明白的子问题被过渡句糊弄过去了。',
          origin: 'human',
          updatedAt: now,
        },
        {
          id: makeBlockId(),
          kind: 'explanation',
          depth: 1,
          text: '只保留「问题、猜想、拆解、解释、证据、开放」六类逻辑组件后，哪条猜想下面没有证据、哪个拆解没有收尾，一眼就能看清。',
          origin: 'human_edited_ai',
          aiSource: {
            originalText:
              '通过将文本单元显式抽象为具备严格逻辑语义的论证原语，创作者得以在写作过程中直观洞察论据缺失与逻辑断层，从而全面赋能深度思考。',
            workbenchKind: 'deduction',
            adoptedAt: now,
          },
          updatedAt: now,
        },
        {
          id: makeBlockId(),
          kind: 'evidence',
          depth: 1,
          text: '把光标停在上方任意一条猜想或问题上，按 ⌘⇧R 可通过 Norm 联网查证一手数据，再将核验结果采纳为带真实出处的证据节点。',
          origin: 'ai_adopted',
          aiSource: {
            originalText:
              '把光标停在上方任意一条猜想或问题上，按 ⌘⇧R 可通过 Norm 联网查证一手数据，再将核验结果采纳为带真实出处的证据节点。',
            workbenchKind: 'research',
            adoptedAt: now,
          },
          updatedAt: now,
        },
        {
          id: makeBlockId(),
          kind: 'open',
          depth: 0,
          text: '当论证超过多少步时，单栏缩进的证明视图会不够用，需要引入跨节点引用？',
          origin: 'human',
          updatedAt: now,
        },
      ],
    },
  };
}

export const computeClientStats = computeLocalStats;
export const exportClientMarkdown = exportCleanMarkdownLocal;
