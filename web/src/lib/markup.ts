export type BlockKind = 'fact' | 'claim' | 'question';

export type BlockDepth = 0 | 1 | 2;
export type BlockOrigin = 'human' | 'ai_adopted' | 'human_edited_ai';
export type WorkbenchKind = 'research' | 'deduction' | 'induction' | 'dialogue';

export const MAX_TITLE_CHARS = 200;
export const MAX_SUBTITLE_CHARS = 500;
export const MAX_BLOCKS = 600;
export const MAX_BLOCK_CHARS = 20_000;

export const BLOCK_KINDS: readonly BlockKind[] = ['fact', 'claim', 'question'];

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

export interface ThinkerMarkupV3 {
  schema: 'thinker-markup/v3';
  blocks: ThinkerBlock[];
}

export type ThinkerMarkup = ThinkerMarkupV3;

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
  unsupportedClaimIds: string[];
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
  kind: BlockKind = 'claim',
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
  kind: BlockKind = 'fact',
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

function claimHasGroundingFacts(blocks: ThinkerBlock[], index: number): boolean {
  const claim = blocks[index];

  for (let j = index + 1; j < blocks.length; j += 1) {
    const next = blocks[j];
    const endsScope =
      next.depth <= claim.depth && (next.kind === 'question' || next.kind === 'claim');
    if (endsScope) break;
    if (next.kind === 'fact' && next.text.trim().length > 0) {
      return true;
    }
  }

  for (let j = index - 1; j >= 0; j -= 1) {
    const prev = blocks[j];
    if (prev.kind === 'question') break;
    if (prev.kind === 'fact' && prev.text.trim().length > 0 && prev.depth >= claim.depth) {
      return true;
    }
    if (
      prev.kind === 'claim' &&
      prev.depth <= claim.depth &&
      prev.aiSource?.workbenchKind !== 'induction'
    ) {
      break;
    }
  }

  return false;
}

export function computeLocalStats(markup: ThinkerMarkup): DocumentStats {
  const countsByKind: Record<BlockKind, number> = {
    fact: 0,
    claim: 0,
    question: 0,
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

  const unsupportedClaimIds: string[] = [];
  for (let i = 0; i < markup.blocks.length; i += 1) {
    const b = markup.blocks[i];
    if (b.kind === 'claim' && b.text.trim() && !claimHasGroundingFacts(markup.blocks, i)) {
      unsupportedClaimIds.push(b.id);
    }
  }

  const branches: ProofBranchWeight[] = [];
  let current: ProofBranchWeight | null = null;
  for (const b of markup.blocks) {
    const len = b.text.trim().length;
    const startsBranch = b.depth === 0 && (b.kind === 'question' || b.kind === 'claim');
    if (startsBranch) {
      current = {
        label: b.text.trim().slice(0, 48) || `(${b.kind})`,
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
          label: b.text.trim().slice(0, 48) || `(${b.kind})`,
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
    humanPct: totalChars === 0 ? 100 : pct(humanChars),
    editedAiPct: pct(editedAiChars),
    aiPct: pct(aiChars),
    countsByKind,
    unsupportedClaimIds,
    branches,
  };
}

export function exportCleanMarkdownLocal(
  title: string,
  subtitle: string,
  markup: ThinkerMarkup,
): string {
  const lines: string[] = [];
  const citations = new Map<string, { index: number; title: string; url: string }>();
  let nextCitationIndex = 1;

  if (title.trim()) lines.push(`# ${title.trim()}`, '');
  if (subtitle.trim()) lines.push(subtitle.trim(), '');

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

    const indent = block.depth > 0 ? '  '.repeat(block.depth - 1) : '';
    switch (block.kind) {
      case 'question':
        lines.push(
          block.depth === 0 ? `## ${body}${citeSuffix}` : `${indent}- **Q:** ${body}${citeSuffix}`,
          '',
        );
        break;
      case 'claim':
        lines.push(
          block.depth === 0 ? `**${body}**${citeSuffix}` : `${indent}- ${body}${citeSuffix}`,
          '',
        );
        break;
      case 'fact':
        lines.push(
          block.depth === 0 ? `> ${body}${citeSuffix}` : `${indent}- ${body}${citeSuffix}`,
          '',
        );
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
  markup: ThinkerMarkup;
} {
  const now = new Date().toISOString();
  if (lang === 'en') {
    return {
      title: 'Three Atoms of Thinking: Fact, Claim, Question',
      subtitle: 'Scope: rigorous thinking aimed at truth—both bottom-up induction and top-down deduction.',
      markup: {
        schema: 'thinker-markup/v3',
        blocks: [
          {
            id: makeBlockId(),
            kind: 'fact',
            depth: 0,
            text: 'In most real inquiries, people start with scattered observations, numbers, and anomalies rather than a fully formed thesis.',
            origin: 'human',
            updatedAt: now,
          },
          {
            id: makeBlockId(),
            kind: 'fact',
            depth: 0,
            text: 'Traditional heading/paragraph editors blur raw facts with unverified opinions inside the same fluent sentence.',
            origin: 'human',
            updatedAt: now,
          },
          {
            id: makeBlockId(),
            kind: 'claim',
            depth: 0,
            text: 'Check 2+ Facts above and click Induce to distill candidate Claims bottom-up; or focus any Claim and press ⌘⇧R to verify or find counterexamples via Norm.',
            origin: 'human_edited_ai',
            aiSource: {
              originalText:
                'By structurally decomposing reasoning into strictly typed atomic primitives, writers are empowered to seamlessly perform both inductive synthesis and deductive verification.',
              workbenchKind: 'induction',
              adoptedAt: now,
            },
            updatedAt: now,
          },
          {
            id: makeBlockId(),
            kind: 'question',
            depth: 0,
            text: 'When does a single-column list of Facts, Claims, and Questions stop being enough for a complex investigation?',
            origin: 'human',
            updatedAt: now,
          },
        ],
      },
    };
  }

  return {
    title: '思考的三个原子：事实、判断、问题',
    subtitle: '边界：面向求真的思考写作，原生支持自下而上的归纳与自上而下的演绎。',
    markup: {
      schema: 'thinker-markup/v3',
      blocks: [
        {
          id: makeBlockId(),
          kind: 'fact',
          depth: 0,
          text: '真实思考往往不是先有结论，而是先攒下一堆零散观察、数据和反常案例。',
          origin: 'human',
          updatedAt: now,
        },
        {
          id: makeBlockId(),
          kind: 'fact',
          depth: 0,
          text: '传统文档工具把事实与观点混在同一段流畅的文字里，未经核验的判断很难被一眼看穿。',
          origin: 'human',
          updatedAt: now,
        },
        {
          id: makeBlockId(),
          kind: 'claim',
          depth: 0,
          text: '只保留「事实 / 判断 / 问题」三类原子：勾选上方 2 条以上事实可一键归纳出候选判断，对着判断按 ⌘⇧R 可通过 Norm 联网查证或找反例。',
          origin: 'human_edited_ai',
          aiSource: {
            originalText:
              '通过将思维过程彻底解构为具备高度正交性的三元认知原语，创作者得以在自下而上的归纳提炼与自上而下的演绎求证之间实现无缝流转。',
            workbenchKind: 'induction',
            adoptedAt: now,
          },
          updatedAt: now,
        },
        {
          id: makeBlockId(),
          kind: 'question',
          depth: 0,
          text: '什么规模的思考，会让单栏的「事实 / 判断 / 问题」清单开始不够用？',
          origin: 'human',
          updatedAt: now,
        },
      ],
    },
  };
}

export const computeClientStats = computeLocalStats;
export const exportClientMarkdown = exportCleanMarkdownLocal;
