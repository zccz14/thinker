import { fail } from './http';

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

export interface ExtractedStyleEdit {
  blockId: string;
  aiText: string;
  humanText: string;
}

const VALID_KINDS = new Set<BlockKind>([
  'h1', 'h2', 'h3', 'paragraph', 'hypothesis', 'question', 'quote', 'list_item',
]);
const VALID_ORIGINS = new Set<BlockOrigin>(['human', 'ai_adopted', 'human_edited_ai']);
const VALID_WORKBENCH_KINDS = new Set<WorkbenchKind>(['research', 'deduction', 'dialogue']);

export function normalizeTextForDiff(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function isMeaningfulStyleEdit(aiText: string, humanText: string): boolean {
  const a = normalizeTextForDiff(aiText);
  const b = normalizeTextForDiff(humanText);
  if (a.length < 12 || b.length < 12) return false;
  if (a === b) return false;
  if (Math.abs(a.length - b.length) >= 4) return true;
  let diffs = 0;
  const maxLen = Math.max(a.length, b.length);
  for (let i = 0; i < maxLen; i += 1) {
    if (a[i] !== b[i]) diffs += 1;
  }
  return diffs >= 4;
}

export function parseMarkup(input: unknown): ThinkerMarkupV1 {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail(400, 'invalid_markup', 'Markup must be a ThinkerMarkupV1 object');
  }
  const obj = input as Record<string, unknown>;
  if (obj.schema !== 'thinker-markup/v1') {
    fail(400, 'invalid_markup_schema', 'Markup schema must be "thinker-markup/v1"');
  }
  if (!Array.isArray(obj.blocks)) {
    fail(400, 'invalid_markup_blocks', 'Markup blocks must be an array');
  }
  if (obj.blocks.length > 600) {
    fail(400, 'too_many_blocks', 'A single essay may contain at most 600 blocks in V1');
  }

  const seenIds = new Set<string>();
  const nowIso = new Date().toISOString();
  const blocks: ThinkerBlock[] = [];

  for (const raw of obj.blocks) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      fail(400, 'invalid_block', 'Each block must be an object');
    }
    const b = raw as Record<string, unknown>;
    const id = typeof b.id === 'string' ? b.id.trim() : '';
    if (!id || id.length > 64 || seenIds.has(id)) {
      fail(400, 'invalid_block_id', 'Each block must have a unique non-empty id (<= 64 chars)');
    }
    seenIds.add(id);

    const kind = b.kind as BlockKind;
    if (!VALID_KINDS.has(kind)) {
      fail(400, 'invalid_block_kind', `Unsupported block kind: ${String(b.kind)}`);
    }

    const text = typeof b.text === 'string' ? b.text : '';
    if (text.length > 20_000) {
      fail(400, 'block_too_long', 'A single block cannot exceed 20,000 characters');
    }

    let origin = b.origin as BlockOrigin;
    if (!VALID_ORIGINS.has(origin)) {
      fail(400, 'invalid_block_origin', `Unsupported block origin: ${String(b.origin)}`);
    }

    let aiSource: AiSourceMeta | undefined;
    if (b.aiSource !== undefined && b.aiSource !== null) {
      if (typeof b.aiSource !== 'object' || Array.isArray(b.aiSource)) {
        fail(400, 'invalid_ai_source', 'aiSource must be an object');
      }
      const meta = b.aiSource as Record<string, unknown>;
      const originalText = typeof meta.originalText === 'string' ? meta.originalText : '';
      const workbenchKind = meta.workbenchKind as WorkbenchKind;
      if (!VALID_WORKBENCH_KINDS.has(workbenchKind)) {
        fail(400, 'invalid_workbench_kind', 'Invalid aiSource.workbenchKind');
      }
      const adoptedAt =
        typeof meta.adoptedAt === 'string' && meta.adoptedAt.trim() ? meta.adoptedAt : nowIso;
      const sources: Citation[] | undefined = Array.isArray(meta.sources)
        ? meta.sources
            .filter(
              (s): s is Record<string, unknown> =>
                Boolean(s && typeof s === 'object' && typeof (s as Record<string, unknown>).url === 'string'),
            )
            .slice(0, 12)
            .map((s) => ({
              title: typeof s.title === 'string' ? s.title.slice(0, 240) : String(s.url),
              url: String(s.url).slice(0, 1024),
              ...(typeof s.snippet === 'string' ? { snippet: s.snippet.slice(0, 500) } : {}),
            }))
        : undefined;
      aiSource = {
        originalText: originalText.slice(0, 20_000),
        workbenchKind,
        adoptedAt,
        ...(sources && sources.length > 0 ? { sources } : {}),
      };
    }

    if (aiSource) {
      if (normalizeTextForDiff(text) !== normalizeTextForDiff(aiSource.originalText)) {
        origin = 'human_edited_ai';
      } else if (origin === 'human') {
        origin = 'ai_adopted';
      }
    } else if (origin === 'ai_adopted' || origin === 'human_edited_ai') {
      aiSource = {
        originalText: text,
        workbenchKind: 'deduction',
        adoptedAt: nowIso,
      };
    }

    const updatedAt =
      typeof b.updatedAt === 'string' && b.updatedAt.trim() ? b.updatedAt : nowIso;

    blocks.push({
      id,
      kind,
      text,
      origin,
      ...(aiSource ? { aiSource } : {}),
      updatedAt,
    });
  }

  return { schema: 'thinker-markup/v1', blocks };
}

export function exportCleanMarkdown(
  title: string,
  subtitle: string,
  markup: ThinkerMarkupV1,
): string {
  const lines: string[] = [];
  const cleanTitle = title.trim();
  const cleanSubtitle = subtitle.trim();

  if (cleanTitle) lines.push(`# ${cleanTitle}`, '');
  if (cleanSubtitle) lines.push(`> ${cleanSubtitle}`, '');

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
      case 'paragraph':
      default:
        lines.push(body, '');
        break;
    }
    prevKind = block.kind;
  }

  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}

export function computeDocumentStats(markup: ThinkerMarkupV1): DocumentStats {
  let totalChars = 0;
  let humanChars = 0;
  let editedAiChars = 0;
  let aiChars = 0;
  let hypothesisCount = 0;
  let questionCount = 0;

  const sections: Array<{ heading: string; blockId: string; charCount: number; blockCount: number }> = [];
  let currentSection = {
    heading: '(Opening)',
    blockId: markup.blocks[0]?.id ?? 'root',
    charCount: 0,
    blockCount: 0,
  };

  for (const block of markup.blocks) {
    const chars = block.text.trim().length;
    totalChars += chars;
    if (block.origin === 'human') humanChars += chars;
    else if (block.origin === 'human_edited_ai') editedAiChars += chars;
    else aiChars += chars;

    if (block.kind === 'hypothesis') hypothesisCount += 1;
    if (block.kind === 'question') questionCount += 1;

    if (block.kind === 'h1' || block.kind === 'h2') {
      if (currentSection.blockCount > 0) sections.push(currentSection);
      currentSection = {
        heading: block.text.trim() || '(Untitled Section)',
        blockId: block.id,
        charCount: chars,
        blockCount: 1,
      };
    } else {
      currentSection.charCount += chars;
      currentSection.blockCount += 1;
    }
  }
  if (currentSection.blockCount > 0) sections.push(currentSection);

  const pct = (part: number): number =>
    totalChars === 0 ? 0 : Math.round((part / totalChars) * 100);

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
    sections: sections.map((sec) => ({
      ...sec,
      sharePct: totalChars === 0 ? 0 : Math.round((sec.charCount / totalChars) * 100),
    })),
  };
}

export function extractStyleEdits(markup: ThinkerMarkupV1): ExtractedStyleEdit[] {
  const edits: ExtractedStyleEdit[] = [];
  for (const block of markup.blocks) {
    if (
      block.origin === 'human_edited_ai' &&
      block.aiSource &&
      isMeaningfulStyleEdit(block.aiSource.originalText, block.text)
    ) {
      edits.push({
        blockId: block.id,
        aiText: block.aiSource.originalText.trim(),
        humanText: block.text.trim(),
      });
    }
  }
  return edits;
}
