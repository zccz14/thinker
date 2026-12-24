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
      ...(sources && sources.length > 0 ? { sources } : {}),
    },
    updatedAt: now,
  };
}

export function updateBlockTextWithProvenance(block: ThinkerBlock, nextText: string): ThinkerBlock {
  const now = new Date().toISOString();
  if (!block.aiSource) {
    return { ...block, text: nextText, origin: 'human', updatedAt: now };
  }
  const origNorm = block.aiSource.originalText.replace(/\s+/g, ' ').trim();
  const nextNorm = nextText.replace(/\s+/g, ' ').trim();
  return {
    ...block,
    text: nextText,
    origin: nextNorm === origNorm ? 'ai_adopted' : 'human_edited_ai',
    updatedAt: now,
  };
}

export function computeClientStats(markup: ThinkerMarkupV2): DocumentStats {
  let totalChars = 0;
  let humanChars = 0;
  let editedAiChars = 0;
  let aiChars = 0;

  const countsByKind: Record<BlockKind, number> = {
    question: 0,
    hypothesis: 0,
    breakdown: 0,
    explanation: 0,
    evidence: 0,
    open: 0,
  };

  const branches: Array<{
    label: string;
    kind: BlockKind;
    blockId: string;
    charCount: number;
    blockCount: number;
  }> = [];
  let current: {
    label: string;
    kind: BlockKind;
    blockId: string;
    charCount: number;
    blockCount: number;
  } | null = null;

  const unsupportedHypothesisIds: string[] = [];

  for (let i = 0; i < markup.blocks.length; i += 1) {
    const b = markup.blocks[i];
    const len = b.text.trim().length;
    totalChars += len;
    countsByKind[b.kind] += 1;

    if (b.origin === 'human') humanChars += len;
    else if (b.origin === 'human_edited_ai') editedAiChars += len;
    else aiChars += len;

    if (b.kind === 'hypothesis' && len > 0) {
      let hasEvidence = false;
      for (let j = i + 1; j < markup.blocks.length; j += 1) {
        const next = markup.blocks[j];
        if (next.depth <= b.depth && (next.kind === 'question' || next.kind === 'hypothesis')) {
          break;
        }
        if (next.kind === 'evidence' && next.text.trim().length > 0) {
          hasEvidence = true;
          break;
        }
      }
      if (!hasEvidence) unsupportedHypothesisIds.push(b.id);
    }

    const startsBranch =
      b.depth === 0 && (b.kind === 'question' || b.kind === 'hypothesis' || b.kind === 'breakdown');
    if (startsBranch) {
      if (current) branches.push(current);
      current = {
        label: b.text.trim().slice(0, 48) || `(${b.kind})`,
        kind: b.kind,
        blockId: b.id,
        charCount: len,
        blockCount: 1,
      };
    } else if (!current) {
      current = {
        label: b.text.trim().slice(0, 48) || `(${b.kind})`,
        kind: b.kind,
        blockId: b.id,
        charCount: len,
        blockCount: 1,
      };
    } else {
      current.charCount += len;
      current.blockCount += 1;
    }
  }
  if (current) branches.push(current);

  const pct = (part: number) => (totalChars === 0 ? 0 : Math.round((part / totalChars) * 100));
  return {
    totalBlocks: markup.blocks.length,
    totalChars,
    humanChars,
    editedAiChars,
    aiChars,
    humanPct: totalChars === 0 ? 100 : pct(humanChars),
    editedAiPct: pct(editedAiChars),
    aiPct: pct(aiChars),
    countsByKind,
    unsupportedHypothesisIds,
    branches: branches.map((s) => ({
      ...s,
      sharePct: totalChars === 0 ? 0 : Math.round((s.charCount / totalChars) * 100),
    })),
  };
}

export function exportClientMarkdown(
  title: string,
  subtitle: string,
  markup: ThinkerMarkupV2,
): string {
  const lines: string[] = [];
  if (title.trim()) lines.push(`# ${title.trim()}`, '');
  if (subtitle.trim()) lines.push(subtitle.trim(), '');

  const citations = new Map<string, { index: number; title: string; url: string }>();
  const registerSources = (sources?: Citation[]): string => {
    if (!sources || sources.length === 0) return '';
    const refs: string[] = [];
    for (const s of sources) {
      const url = s.url.trim();
      if (!url) continue;
      let existing = citations.get(url);
      if (!existing) {
        existing = { index: citations.size + 1, title: s.title?.trim() || url, url };
        citations.set(url, existing);
      }
      refs.push(`[${existing.index}]`);
    }
    return refs.length > 0 ? ` ${refs.join('')}` : '';
  };

  for (const block of markup.blocks) {
    const body = block.text.trim();
    if (!body) continue;
    const citeSuffix = registerSources(block.aiSource?.sources);
    const indent = block.depth > 0 ? '  '.repeat(block.depth - 1) : '';

    switch (block.kind) {
      case 'question':
        lines.push(block.depth === 0 ? `## ${body}` : `${indent}- **Q:** ${body}`, '');
        break;
      case 'hypothesis':
        lines.push(
          block.depth === 0 ? `**${body}**${citeSuffix}` : `${indent}- **${body}**${citeSuffix}`,
          '',
        );
        break;
      case 'breakdown':
        lines.push(block.depth === 0 ? `### ${body}` : `${indent}- ${body}`, '');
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
        lines.push(`${indent}> [Open] ${body}`, '');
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
