import { fail } from './http';

/**
 * thinker-markup/v3 — Three First-Principles Thinking Atoms.
 * Strips away typographical structuralism and heavy editorial taxonomies.
 * Every node is strictly one of three universal primitives:
 *   - fact     (事实): observation, sample, empirical data, or primary case
 *   - claim    (判断): induced pattern, hypothesis, causal mechanism, or sub-argument
 *   - question (问题): confusion, contradiction, or unresolved open problem
 */
export type BlockKind = 'fact' | 'claim' | 'question';

export type BlockDepth = 0 | 1 | 2;

export type BlockOrigin = 'human' | 'ai_adopted' | 'human_edited_ai';
export type WorkbenchKind = 'research' | 'deduction' | 'induction' | 'dialogue';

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

export interface ExtractedStyleEdit {
  blockId: string;
  aiText: string;
  humanText: string;
}

export const BLOCK_KINDS: readonly BlockKind[] = ['fact', 'claim', 'question'];

const VALID_KINDS = new Set<BlockKind>(BLOCK_KINDS);
const VALID_ORIGINS = new Set<BlockOrigin>(['human', 'ai_adopted', 'human_edited_ai']);
const VALID_WORKBENCH_KINDS = new Set<WorkbenchKind>([
  'research',
  'deduction',
  'induction',
  'dialogue',
]);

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
    case 'quote':
      return 'fact';
    case 'hypothesis':
    case 'h1':
    case 'h2':
    case 'h3':
    case 'list_item':
    case 'paragraph':
    default:
      return 'claim';
  }
}

function mapLegacyV2Kind(raw: unknown): BlockKind {
  switch (raw) {
    case 'evidence':
      return 'fact';
    case 'question':
    case 'open':
      return 'question';
    case 'hypothesis':
    case 'breakdown':
    case 'explanation':
    default:
      return 'claim';
  }
}

/**
 * Upgrades legacy thinker-markup/v1 and thinker-markup/v2 rows stored in D1 to v3 on read,
 * preserving every block's text, provenance, citations, and depth without data loss.
 */
export function upgradeStoredMarkup(raw: unknown): ThinkerMarkupV3 {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const schema = (raw as Record<string, unknown>).schema;
    if (schema === 'thinker-markup/v1') {
      const legacy = raw as { blocks?: Array<Record<string, unknown>> };
      const converted = {
        schema: 'thinker-markup/v3',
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
    if (schema === 'thinker-markup/v2') {
      const legacy = raw as { blocks?: Array<Record<string, unknown>> };
      const converted = {
        schema: 'thinker-markup/v3',
        blocks: Array.isArray(legacy.blocks)
          ? legacy.blocks.map((b) => ({
              ...b,
              kind: mapLegacyV2Kind(b.kind),
              depth: clampDepth(b.depth),
            }))
          : [],
      };
      return parseMarkup(converted, { strictUrls: false });
    }
  }
  return parseMarkup(raw, { strictUrls: false });
}

export function parseMarkup(
  input: unknown,
  options: { strictUrls?: boolean } = {},
): ThinkerMarkupV3 {
  const strictUrls = options.strictUrls !== false;

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail(400, 'invalid_markup', 'Markup must be a ThinkerMarkupV3 object');
  }
  const obj = input as Record<string, unknown>;
  if (obj.schema !== 'thinker-markup/v3') {
    fail(400, 'invalid_markup_schema', 'Markup schema must be "thinker-markup/v3"');
  }
  if (!Array.isArray(obj.blocks)) {
    fail(400, 'invalid_markup_blocks', 'Markup blocks must be an array');
  }
  if (obj.blocks.length > MAX_BLOCKS) {
    fail(400, 'too_many_blocks', `A single proof may contain at most ${MAX_BLOCKS} nodes in V1`);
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
        `Unsupported atom kind: ${String(b.kind)}. Expected one of: ${BLOCK_KINDS.join(', ')}`,
      );
    }

    const depth = clampDepth(b.depth);

    const text = typeof b.text === 'string' ? b.text : '';
    if (text.length > MAX_BLOCK_CHARS) {
      fail(400, 'block_too_long', `A single node cannot exceed ${MAX_BLOCK_CHARS} characters`);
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

  return { schema: 'thinker-markup/v3', blocks };
}

/**
 * Renders thinker-markup/v3 atoms into clean, plain Markdown.
 * Strips all internal human/AI provenance metadata and collects verified http(s) URLs
 * into a clean reference list.
 */
export function exportCleanMarkdown(
  title: string,
  subtitle: string,
  markup: ThinkerMarkupV3,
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
      case 'claim':
        if (block.depth === 0) {
          lines.push(`**${body}**${citeSuffix}`, '');
        } else {
          lines.push(`${indent}- ${body}${citeSuffix}`, '');
        }
        break;
      case 'fact':
        if (block.depth === 0) {
          lines.push(`> ${body}${citeSuffix}`, '');
        } else {
          lines.push(`${indent}- ${body}${citeSuffix}`, '');
        }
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

/**
 * Checks whether a claim has grounding facts either:
 * - deductively (facts following the claim within its local scope), OR
 * - inductively (preceding facts in the same contiguous run before this claim).
 */
function claimHasGroundingFacts(blocks: ThinkerBlock[], index: number): boolean {
  const claim = blocks[index];

  // Top-down deduction: look forward within claim's local scope
  for (let j = index + 1; j < blocks.length; j += 1) {
    const next = blocks[j];
    const endsScope =
      next.depth <= claim.depth && (next.kind === 'question' || next.kind === 'claim');
    if (endsScope) break;
    if (next.kind === 'fact' && next.text.trim().length > 0) {
      return true;
    }
  }

  // Bottom-up induction: look backward for immediately preceding facts not separated by a question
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

export function computeDocumentStats(markup: ThinkerMarkupV3): DocumentStats {
  let totalChars = 0;
  let humanChars = 0;
  let editedAiChars = 0;
  let aiChars = 0;

  const countsByKind: Record<BlockKind, number> = {
    fact: 0,
    claim: 0,
    question: 0,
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

  const unsupportedClaimIds: string[] = [];

  for (let i = 0; i < markup.blocks.length; i += 1) {
    const block = markup.blocks[i];
    const chars = block.text.trim().length;
    totalChars += chars;
    countsByKind[block.kind] += 1;

    if (block.origin === 'human') humanChars += chars;
    else if (block.origin === 'human_edited_ai') editedAiChars += chars;
    else aiChars += chars;

    if (block.kind === 'claim' && chars > 0 && !claimHasGroundingFacts(markup.blocks, i)) {
      unsupportedClaimIds.push(block.id);
    }

    const startsBranch =
      block.depth === 0 && (block.kind === 'question' || block.kind === 'claim');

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
    unsupportedClaimIds,
    branches: branches.map((b) => ({
      ...b,
      sharePct: totalChars === 0 ? 0 : Math.round((b.charCount / totalChars) * 100),
    })),
  };
}

export function extractStyleEdits(markup: ThinkerMarkupV3): ExtractedStyleEdit[] {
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
