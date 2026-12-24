export type BlockKind =
  | 'h1'
  | 'h2'
  | 'h3'
  | 'paragraph'
  | 'hypothesis'
  | 'question'
  | 'quote'
  | 'list_item';

export type BlockOrigin = 'human' | 'ai_adopted' | 'human_edited_ai';
export type WorkbenchKind = 'research' | 'deduction' | 'dialogue';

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
  text: string;
  origin: BlockOrigin;
  aiSource?: AiSourceMeta;
  updatedAt: string;
}

export interface ThinkerMarkupV1 {
  schema: 'thinker-markup/v1';
  blocks: ThinkerBlock[];
}

export interface SectionWeight {
  heading: string;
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
  hypothesisCount: number;
  questionCount: number;
  sections: SectionWeight[];
}

export function makeBlockId(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return `blk_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export function createHumanBlock(kind: BlockKind = 'paragraph', text = ''): ThinkerBlock {
  return {
    id: makeBlockId(),
    kind,
    text,
    origin: 'human',
    updatedAt: new Date().toISOString(),
  };
}

export function createAdoptedAiBlock(
  text: string,
  workbenchKind: WorkbenchKind,
  sources?: Citation[],
): ThinkerBlock {
  const now = new Date().toISOString();
  return {
    id: makeBlockId(),
    kind: 'paragraph',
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

export function computeClientStats(markup: ThinkerMarkupV1): DocumentStats {
  let totalChars = 0;
  let humanChars = 0;
  let editedAiChars = 0;
  let aiChars = 0;
  let hypothesisCount = 0;
  let questionCount = 0;

  const sections: Array<{ heading: string; blockId: string; charCount: number; blockCount: number }> = [];
  let current = {
    heading: '(Opening)',
    blockId: markup.blocks[0]?.id ?? 'root',
    charCount: 0,
    blockCount: 0,
  };

  for (const b of markup.blocks) {
    const len = b.text.trim().length;
    totalChars += len;
    if (b.origin === 'human') humanChars += len;
    else if (b.origin === 'human_edited_ai') editedAiChars += len;
    else aiChars += len;
    if (b.kind === 'hypothesis') hypothesisCount += 1;
    if (b.kind === 'question') questionCount += 1;

    if (b.kind === 'h1' || b.kind === 'h2') {
      if (current.blockCount > 0) sections.push(current);
      current = { heading: b.text.trim() || '(Section)', blockId: b.id, charCount: len, blockCount: 1 };
    } else {
      current.charCount += len;
      current.blockCount += 1;
    }
  }
  if (current.blockCount > 0) sections.push(current);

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
    hypothesisCount,
    questionCount,
    sections: sections.map((s) => ({
      ...s,
      sharePct: totalChars === 0 ? 0 : Math.round((s.charCount / totalChars) * 100),
    })),
  };
}

export function exportClientMarkdown(
  title: string,
  subtitle: string,
  markup: ThinkerMarkupV1,
): string {
  const lines: string[] = [];
  if (title.trim()) lines.push(`# ${title.trim()}`, '');
  if (subtitle.trim()) lines.push(`> ${subtitle.trim()}`, '');

  let prevKind: BlockKind | null = null;
  for (const block of markup.blocks) {
    const body = block.text.trim();
    if (!body) continue;
    if (prevKind === 'list_item' && block.kind !== 'list_item') lines.push('');
    switch (block.kind) {
      case 'h1':
        lines.push(`# ${body}`, '');
        break;
      case 'h2':
        lines.push(`## ${body}`, '');
        break;
      case 'h3':
        lines.push(`### ${body}`, '');
        break;
      case 'quote':
        lines.push(body.split('\n').map((l) => `> ${l}`).join('\n'), '');
        break;
      case 'list_item':
        lines.push(`- ${body}`);
        break;
      case 'hypothesis':
        lines.push(`**${body}**`, '');
        break;
      case 'question':
        lines.push(`> ${body}`, '');
        break;
      default:
        lines.push(body, '');
        break;
    }
    prevKind = block.kind;
  }
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}

export function createStarterEssay(lang: 'zh' | 'en'): {
  title: string;
  subtitle: string;
  markup: ThinkerMarkupV1;
} {
  const now = new Date().toISOString();
  if (lang === 'en') {
    return {
      title: 'Why AI-Native Writing Must Separate Thinking from Drafting',
      subtitle: 'Notes on escaping AI slop while using live evidence and MECE deduction',
      markup: {
        schema: 'thinker-markup/v1',
        blocks: [
          {
            id: makeBlockId(),
            kind: 'hypothesis',
            text: 'Most "AI writing tools" degrade thinking because they collapse generation into the prose canvas, turning authors into passive editors of fluent slop.',
            origin: 'human',
            updatedAt: now,
          },
          {
            id: makeBlockId(),
            kind: 'paragraph',
            text: 'Real depth emerges slowly: you state a sharp hypothesis, confront where the argument forks, test it against primary data, and rewrite every surviving claim in your own voice.',
            origin: 'human',
            updatedAt: now,
          },
          {
            id: makeBlockId(),
            kind: 'question',
            text: 'What empirical studies measure how LLM autocomplete affects human recall, analytical rigor, or original argument structure?',
            origin: 'human',
            updatedAt: now,
          },
          {
            id: makeBlockId(),
            kind: 'h2',
            text: 'Keeping Provenance Visible',
            origin: 'human',
            updatedAt: now,
          },
          {
            id: makeBlockId(),
            kind: 'paragraph',
            text: 'Treating AI-adopted sentences as visibly provisional creates healthy friction: until you rewrite a passage in your own cadence, the canvas quietly reminds you it is not yet yours.',
            origin: 'human_edited_ai',
            aiSource: {
              originalText:
                'By visually distinguishing AI-generated suggestions from human-authored paragraphs, writers are gently reminded to review, refine, and personalize adopted passages before publication.',
              workbenchKind: 'deduction',
              adoptedAt: now,
            },
            updatedAt: now,
          },
          {
            id: makeBlockId(),
            kind: 'paragraph',
            text: 'Press ⌘K on any claim or question above to summon the isolated Workbench for live web research via Norm, MECE branch deduction, or parallel dialogue.',
            origin: 'ai_adopted',
            aiSource: {
              originalText:
                'Press ⌘K on any claim or question above to summon the isolated Workbench for live web research via Norm, MECE branch deduction, or parallel dialogue.',
              workbenchKind: 'dialogue',
              adoptedAt: now,
            },
            updatedAt: now,
          },
        ],
      },
    };
  }

  return {
    title: '为什么真正的 AI-Native 写作必须把「推演」与「正文」隔离',
    subtitle: '关于摆脱 AI Slop、用实时证据与完备推演逼出深度思考的一份草稿',
    markup: {
      schema: 'thinker-markup/v1',
      blocks: [
        {
          id: makeBlockId(),
          kind: 'hypothesis',
          text: '现有文档工具的 AI 插件之所以容易产出流利但空洞的 Slop，本质原因在于把「生成」直接灌进了「正文」，剥夺了人类看着自己思路一点点长出来的过程。',
          origin: 'human',
          updatedAt: now,
        },
        {
          id: makeBlockId(),
          kind: 'paragraph',
          text: '真正困难的从来不是把句子写通顺，而是三件事：提出猜想后论证迅速分裂、容易头轻脚重收不回来；遇到盲区时缺少完备严谨的分支推演；以及每条核心判断背后缺少扎实的一手数据支撑。',
          origin: 'human',
          updatedAt: now,
        },
        {
          id: makeBlockId(),
          kind: 'question',
          text: '目前有哪些实证研究量化了「行内 AI 自动续写」对人类写作者论证深度、批判性思考与观点同质化的影响？',
          origin: 'human',
          updatedAt: now,
        },
        {
          id: makeBlockId(),
          kind: 'h2',
          text: '让人机边界始终轻度可见',
          origin: 'human',
          updatedAt: now,
        },
        {
          id: makeBlockId(),
          kind: 'paragraph',
          text: '把挑进正文的 AI 片段显式标成「尚未手洗的暂存态」，会制造一种恰到好处的摩擦力：只要还没用自己的节奏重写一遍，页面就会安静提醒你——这段话还不真正属于你。',
          origin: 'human_edited_ai',
          aiSource: {
            originalText:
              '通过在编辑器中对 AI 生成并被用户采纳的文本进行轻度视觉标记，可以有效提醒创作者对内容进行进一步审校和个性化润色，从而提升最终文章的原创性与风格一致性。',
            workbenchKind: 'deduction',
            adoptedAt: now,
          },
          updatedAt: now,
        },
        {
          id: makeBlockId(),
          kind: 'paragraph',
          text: '将光标停在上方任意一条猜想或问题上，按 ⌘K（或 Ctrl+K）即可在正文之外呼出专属工作台，通过 Norm 发起联网求证、MECE 分支推演或并行追问。',
          origin: 'ai_adopted',
          aiSource: {
            originalText:
              '将光标停在上方任意一条猜想或问题上，按 ⌘K（或 Ctrl+K）即可在正文之外呼出专属工作台，通过 Norm 发起联网求证、MECE 分支推演或并行追问。',
            workbenchKind: 'dialogue',
            adoptedAt: now,
          },
          updatedAt: now,
        },
      ],
    },
  };
}
