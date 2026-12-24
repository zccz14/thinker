import { fail } from './http';

/**
 * thinker-markup/v2 — Proof-Oriented Logical Primitives.
 * Strips away typographical structuralism (H1/H2/H3/paragraph) and models an essay
 * strictly as a chain of logical proof steps.
 */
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

export type ThinkerMarkup = ThinkerMarkupV2;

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

export interface ExtractedStyleEdit {
  blockId: string;
  aiText: string;
  humanText: string;
}

export const BLOCK_KINDS: readonly BlockKind[] = [
  'question',
  'hypothesis',
  'breakdown',
  'explanation',
  'evidence',
  'open',
];

const VALID_KINDS = new Set<BlockKind>(BLOCK_KINDS);
const VALID_ORIGINS = new Set<BlockOrigin>(['human', 'ai_adopted', 'human_edited_ai']);
const VALID_WORKBENCH_KINDS = new Set<WorkbenchKind>(['research', 'deduction', 'dialogue']);

/**
 * Validate and normalize an external citation URL.
 * Accepts strictly absolute http:// or https:// URLs without control characters.
 */
export function sanitizeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1024) return null;
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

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

function clampDepth(raw: unknown): BlockDepth {
  if (raw === 1 || raw === 2) return raw;
  return 0;
}

function mapLegacyV1Kind(raw: unknown): BlockKind {
  switch (raw) {
    case 'question':
      return 'question';
    case 'hypothesis':
      return 'hypothesis';
    case 'h1':
    case 'h2':
    case 'h3':
      return 'breakdown';
    case 'quote':
      return 'evidence';
    case 'list_item':
    case 'paragraph':
    default:
      return 'explanation';
  }
}

/**
 * Upgrades legacy thinker-markup/v1 rows stored in D1 to v2 on read,
 * filtering any unsafe legacy citation URLs rather than failing read.
 */
export function upgradeStoredMarkup(raw: unknown): ThinkerMarkupV2 {
  if (
    raw &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    (raw as Record<string, unknown>).schema === 'thinker-markup/v1'
  ) {
    const legacy = raw as { blocks?: Array<Record<string, unknown>> };
    const converted = {
      schema: 'thinker-markup/v2',
      blocks: Array.isArray(legacy.blocks)
        ? legacy.blocks.map((b) => ({
            ...b,
            kind: mapLegacyV1Kind(b.kind),
            depth: b.kind === 'list_item' ? 1 : 0,
          }))
        : [],
    };
    return parseMarkup(converted, { strictUrls: false });
  }
  return parseMarkup(raw, { strictUrls: false });
}

export function parseMarkup(
  input: unknown,
  options: { strictUrls?: boolean } = {},
): ThinkerMarkupV2 {
  const strictUrls = options.strictUrls !== false;

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail(400, 'invalid_markup', 'Markup must be a ThinkerMarkupV2 object');
  }
  const obj = input as Record<string, unknown>;
  if (obj.schema !== 'thinker-markup/v2') {
    fail(400, 'invalid_markup_schema', 'Markup schema must be "thinker-markup/v2"');
  }
  if (!Array.isArray(obj.blocks)) {
    fail(400, 'invalid_markup_blocks', 'Markup blocks must be an array');
  }
  if (obj.blocks.length > MAX_BLOCKS) {
    fail(400, 'too_many_blocks', `A single proof may contain at most ${MAX_BLOCKS} logical nodes in V1`);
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
      fail(
        400,
        'invalid_block_kind',
        `Unsupported logical component kind: ${String(b.kind)}. Expected one of: ${BLOCK_KINDS.join(', ')}`,
      );
    }

    const depth = clampDepth(b.depth);

    const text = typeof b.text === 'string' ? b.text : '';
    if (text.length > MAX_BLOCK_CHARS) {
      fail(400, 'block_too_long', `A single logical node cannot exceed ${MAX_BLOCK_CHARS} characters`);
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

      let sources: Citation[] | undefined;
      if (Array.isArray(meta.sources)) {
        const cleanedSources: Citation[] = [];
        for (const rawSource of meta.sources.slice(0, 12)) {
          if (!rawSource || typeof rawSource !== 'object' || Array.isArray(rawSource)) {
            if (strictUrls) fail(400, 'invalid_citation', 'Each citation must be an object');
            continue;
          }
          const s = rawSource as Record<string, unknown>;
          const safeUrl = sanitizeHttpUrl(s.url);
          if (!safeUrl) {
            if (strictUrls) {
              fail(
                400,
                'invalid_citation_url',
                'Citation URLs must be valid absolute http:// or https:// URLs',
              );
            }
            continue;
          }
          cleanedSources.push({
            title:
              typeof s.title === 'string' && s.title.trim()
                ? s.title.trim().slice(0, 240)
                : safeUrl,
            url: safeUrl,
            ...(typeof s.snippet === 'string' ? { snippet: s.snippet.slice(0, 500) } : {}),
          });
        }
        if (cleanedSources.length > 0) sources = cleanedSources;
      }

      aiSource = {
        originalText: originalText.slice(0, MAX_BLOCK_CHARS),
        workbenchKind,
        adoptedAt,
        ...(sources ? { sources } : {}),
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
      depth,
      text,
      origin,
      ...(aiSource ? { aiSource } : {}),
      updatedAt,
    });
  }

  return { schema: 'thinker-markup/v2', blocks };
}

/**
 * Renders thinker-markup/v2 proof nodes into clean, plain Markdown.
 * Strips all internal human/AI provenance metadata; collects verified http(s) URLs
 * into a clean reference list and keeps unresolved open problems explicit.
 */
export function exportCleanMarkdown(
  title: string,
  subtitle: string,
  markup: ThinkerMarkupV2,
): string {
  const lines: string[] = [];
  const cleanTitle = title.trim();
  const cleanSubtitle = subtitle.trim();

  if (cleanTitle) lines.push(`# ${cleanTitle}`, '');
  if (cleanSubtitle) lines.push(cleanSubtitle, '');

  const citations = new Map<string, { index: number; title: string; url: string }>();
  const registerSources = (sources?: Citation[]): string => {
    if (!sources || sources.length === 0) return '';
    const refs: string[] = [];
    for (const s of sources) {
      const url = sanitizeHttpUrl(s.url);
      if (!url) continue;
      let existing = citations.get(url);
      if (!existing) {
        existing = { index: citations.size + 1, title: s.title?.trim() || url, url };
        citations.set(url, existing);
      }
      refs.push(`[${existing.index}]`);
    }
    // Space-separated references prevent `[1][2]` from being parsed as a single Markdown link
    return refs.length > 0 ? ` ${refs.join(' ')}` : '';
  };

  for (const block of markup.blocks) {
    const body = block.text.trim();
    if (!body) continue;
    const citeSuffix = registerSources(block.aiSource?.sources);
    const indent = block.depth > 0 ? '  '.repeat(block.depth - 1) : '';

    switch (block.kind) {
      case 'question':
        if (block.depth === 0) {
          lines.push(`## ${body}${citeSuffix}`, '');
        } else {
          lines.push(`${indent}- **Q:** ${body}${citeSuffix}`, '');
        }
        break;
      case 'hypothesis':
        if (block.depth === 0) {
          lines.push(`**${body}**${citeSuffix}`, '');
        } else {
          lines.push(`${indent}- **${body}**${citeSuffix}`, '');
        }
        break;
      case 'breakdown':
        if (block.depth === 0) {
          lines.push(`### ${body}${citeSuffix}`, '');
        } else {
          lines.push(`${indent}- ${body}${citeSuffix}`, '');
        }
        break;
      case 'explanation':
        if (block.depth === 0) {
          lines.push(`${body}${citeSuffix}`, '');
        } else {
          lines.push(`${indent}- ${body}${citeSuffix}`, '');
        }
        break;
      case 'evidence':
        if (block.depth === 0) {
          lines.push(`> ${body}${citeSuffix}`, '');
        } else {
          lines.push(`${indent}- ${body}${citeSuffix}`, '');
        }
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

export function computeDocumentStats(markup: ThinkerMarkupV2): DocumentStats {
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
  let currentBranch: {
    label: string;
    kind: BlockKind;
    blockId: string;
    charCount: number;
    blockCount: number;
  } | null = null;

  const unsupportedHypothesisIds: string[] = [];

  for (let i = 0; i < markup.blocks.length; i += 1) {
    const block = markup.blocks[i];
    const chars = block.text.trim().length;
    totalChars += chars;
    countsByKind[block.kind] += 1;

    if (block.origin === 'human') humanChars += chars;
    else if (block.origin === 'human_edited_ai') editedAiChars += chars;
    else aiChars += chars;

    // A hypothesis is supported only by evidence inside its own logical scope,
    // stopping at the next peer/outer branch boundary (question, hypothesis, breakdown, open).
    if (block.kind === 'hypothesis' && chars > 0) {
      let hasEvidence = false;
      for (let j = i + 1; j < markup.blocks.length; j += 1) {
        const next = markup.blocks[j];
        const endsScope =
          next.depth <= block.depth &&
          (next.kind === 'question' ||
            next.kind === 'hypothesis' ||
            next.kind === 'breakdown' ||
            next.kind === 'open');
        if (endsScope) break;
        if (next.kind === 'evidence' && next.text.trim().length > 0) {
          hasEvidence = true;
          break;
        }
      }
      if (!hasEvidence) unsupportedHypothesisIds.push(block.id);
    }

    const startsBranch =
      block.depth === 0 &&
      (block.kind === 'question' || block.kind === 'hypothesis' || block.kind === 'breakdown');

    if (startsBranch) {
      if (currentBranch) branches.push(currentBranch);
      currentBranch = {
        label: block.text.trim().slice(0, 48) || `(${block.kind})`,
        kind: block.kind,
        blockId: block.id,
        charCount: chars,
        blockCount: 1,
      };
    } else {
      if (!currentBranch) {
        currentBranch = {
          label: block.text.trim().slice(0, 48) || `(${block.kind})`,
          kind: block.kind,
          blockId: block.id,
          charCount: chars,
          blockCount: 1,
        };
      } else {
        currentBranch.charCount += chars;
        currentBranch.blockCount += 1;
      }
    }
  }
  if (currentBranch) branches.push(currentBranch);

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
    countsByKind,
    unsupportedHypothesisIds,
    branches: branches.map((b) => ({
      ...b,
      sharePct: totalChars === 0 ? 0 : Math.round((b.charCount / totalChars) * 100),
    })),
  };
}

export function extractStyleEdits(markup: ThinkerMarkupV2): ExtractedStyleEdit[] {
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
