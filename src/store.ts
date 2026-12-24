import { fail, randomId } from './http';
import {
  MAX_SUBTITLE_CHARS,
  MAX_TITLE_CHARS,
  extractStyleEdits,
  upgradeStoredMarkup,
  type ThinkerMarkupV2,
} from './markup';

export interface DocumentSummary {
  id: string;
  title: string;
  subtitle: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
  blockCount: number;
  charCount: number;
}

export interface DocumentListPage {
  items: DocumentSummary[];
  nextCursor: string | null;
}

export interface DocumentRecord {
  id: string;
  title: string;
  subtitle: string;
  markup: ThinkerMarkupV2;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface WorkbenchEntryRecord {
  id: string;
  documentId: string;
  blockId: string;
  blockTextHash: string;
  kind: 'research' | 'deduction' | 'dialogue' | 'audit';
  prompt: string;
  payload: unknown;
  model: string;
  costNanos: number;
  createdAt: number;
}

export interface StyleSampleRow {
  id: string;
  documentId: string;
  blockId: string;
  aiText: string;
  humanText: string;
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
}

function validateTitleAndSubtitle(rawTitle: string, rawSubtitle?: string): {
  title: string;
  subtitle: string;
} {
  const title = rawTitle.trim();
  if (title.length > MAX_TITLE_CHARS) {
    fail(400, 'title_too_long', `Title cannot exceed ${MAX_TITLE_CHARS} characters`);
  }
  const subtitle = (rawSubtitle ?? '').trim();
  if (subtitle.length > MAX_SUBTITLE_CHARS) {
    fail(400, 'subtitle_too_long', `Subtitle cannot exceed ${MAX_SUBTITLE_CHARS} characters`);
  }
  return { title: title || 'Untitled Proof', subtitle };
}

function parseDocCursor(cursor?: string): { updatedAt: number; id: string } | null {
  if (!cursor) return null;
  const sep = cursor.indexOf(':');
  if (sep <= 0) return null;
  const ts = Number(cursor.slice(0, sep));
  const id = cursor.slice(sep + 1).trim();
  if (!Number.isFinite(ts) || !id) return null;
  return { updatedAt: ts, id };
}

export async function listDocuments(
  db: D1Database,
  workspaceHash: string,
  options: { limit?: number; cursor?: string } = {},
): Promise<DocumentListPage> {
  const limit = Math.min(Math.max(Math.floor(options.limit ?? 50), 1), 100);
  const parsedCursor = parseDocCursor(options.cursor);

  const stmt = parsedCursor
    ? db
        .prepare(
          `SELECT id, title, subtitle, markup_json, revision, created_at, updated_at
           FROM documents
           WHERE workspace_hash = ?
             AND (updated_at < ? OR (updated_at = ? AND id < ?))
           ORDER BY updated_at DESC, id DESC
           LIMIT ?`,
        )
        .bind(workspaceHash, parsedCursor.updatedAt, parsedCursor.updatedAt, parsedCursor.id, limit + 1)
    : db
        .prepare(
          `SELECT id, title, subtitle, markup_json, revision, created_at, updated_at
           FROM documents
           WHERE workspace_hash = ?
           ORDER BY updated_at DESC, id DESC
           LIMIT ?`,
        )
        .bind(workspaceHash, limit + 1);

  const result = await stmt.all<{
    id: string;
    title: string;
    subtitle: string;
    markup_json: string;
    revision: number;
    created_at: number;
    updated_at: number;
  }>();

  const rows = result.results ?? [];
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;

  const items: DocumentSummary[] = pageRows.map((row) => {
    let blockCount = 0;
    let charCount = 0;
    try {
      const parsed = JSON.parse(row.markup_json) as ThinkerMarkupV2;
      if (Array.isArray(parsed.blocks)) {
        blockCount = parsed.blocks.length;
        for (const b of parsed.blocks) charCount += (b.text ?? '').trim().length;
      }
    } catch {
      // ignore corrupted legacy summary count
    }
    return {
      id: row.id,
      title: row.title,
      subtitle: row.subtitle,
      revision: row.revision,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      blockCount,
      charCount,
    };
  });

  const last = pageRows[pageRows.length - 1];
  const nextCursor = hasMore && last ? `${last.updated_at}:${last.id}` : null;
  return { items, nextCursor };
}

export async function getDocument(
  db: D1Database,
  workspaceHash: string,
  documentId: string,
): Promise<DocumentRecord | null> {
  const row = await db
    .prepare(
      `SELECT id, title, subtitle, markup_json, revision, created_at, updated_at
       FROM documents
       WHERE workspace_hash = ? AND id = ?`,
    )
    .bind(workspaceHash, documentId)
    .first<{
      id: string;
      title: string;
      subtitle: string;
      markup_json: string;
      revision: number;
      created_at: number;
      updated_at: number;
    }>();

  if (!row) return null;
  const markup = upgradeStoredMarkup(JSON.parse(row.markup_json));
  return {
    id: row.id,
    title: row.title,
    subtitle: row.subtitle,
    markup,
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function buildStyleSyncStatements(
  db: D1Database,
  workspaceHash: string,
  documentId: string,
  markup: ThinkerMarkupV2,
  now: number,
): D1PreparedStatement[] {
  const edits = extractStyleEdits(markup);
  const stmts: D1PreparedStatement[] = [];

  if (edits.length === 0) {
    stmts.push(
      db
        .prepare(
          `DELETE FROM style_samples
           WHERE workspace_hash = ? AND document_id = ? AND dismissed = 0`,
        )
        .bind(workspaceHash, documentId),
    );
    return stmts;
  }

  const placeholders = edits.map(() => '?').join(', ');
  stmts.push(
    db
      .prepare(
        `DELETE FROM style_samples
         WHERE workspace_hash = ? AND document_id = ? AND dismissed = 0
           AND block_id NOT IN (${placeholders})`,
      )
      .bind(workspaceHash, documentId, ...edits.map((e) => e.blockId)),
  );

  for (const edit of edits) {
    const id = randomId('sty');
    stmts.push(
      db
        .prepare(
          `INSERT INTO style_samples (id, workspace_hash, document_id, block_id, ai_text, human_text, pinned, dismissed, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?)
           ON CONFLICT (workspace_hash, document_id, block_id)
           DO UPDATE SET
             ai_text = excluded.ai_text,
             human_text = excluded.human_text,
             updated_at = excluded.updated_at
           WHERE style_samples.dismissed = 0
             AND (style_samples.ai_text != excluded.ai_text OR style_samples.human_text != excluded.human_text)`,
        )
        .bind(id, workspaceHash, documentId, edit.blockId, edit.aiText, edit.humanText, now, now),
    );
  }
  return stmts;
}

async function runStatementsAtomically(db: D1Database, stmts: D1PreparedStatement[]): Promise<void> {
  if (stmts.length === 0) return;
  if (typeof db.batch === 'function') {
    await db.batch(stmts);
    return;
  }
  for (const stmt of stmts) {
    await stmt.run();
  }
}

export async function createDocument(
  db: D1Database,
  workspaceHash: string,
  input: {
    title: string;
    subtitle?: string;
    markup: ThinkerMarkupV2;
    skipStyleSync?: boolean;
  },
): Promise<DocumentRecord> {
  const { title, subtitle } = validateTitleAndSubtitle(input.title, input.subtitle);
  const id = randomId('doc');
  const now = Date.now();
  const markupJson = JSON.stringify(input.markup);

  const insertDoc = db
    .prepare(
      `INSERT INTO documents (id, workspace_hash, title, subtitle, markup_json, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
    )
    .bind(id, workspaceHash, title, subtitle, markupJson, now, now);

  const styleStmts = input.skipStyleSync
    ? []
    : buildStyleSyncStatements(db, workspaceHash, id, input.markup, now);

  await runStatementsAtomically(db, [insertDoc, ...styleStmts]);

  return { id, title, subtitle, markup: input.markup, revision: 1, createdAt: now, updatedAt: now };
}

export async function updateDocument(
  db: D1Database,
  workspaceHash: string,
  documentId: string,
  input: {
    title: string;
    subtitle?: string;
    markup: ThinkerMarkupV2;
    expectedRevision: number;
  },
): Promise<DocumentRecord> {
  if (!Number.isInteger(input.expectedRevision) || input.expectedRevision < 1) {
    fail(400, 'invalid_revision', 'expectedRevision must be a positive integer');
  }
  const { title, subtitle } = validateTitleAndSubtitle(input.title, input.subtitle);
  const now = Date.now();
  const markupJson = JSON.stringify(input.markup);

  // Strict CAS update returning authoritative database revision and created_at
  const updated = await db
    .prepare(
      `UPDATE documents
       SET title = ?, subtitle = ?, markup_json = ?, revision = revision + 1, updated_at = ?
       WHERE workspace_hash = ? AND id = ? AND revision = ?
       RETURNING revision, created_at`,
    )
    .bind(title, subtitle, markupJson, now, workspaceHash, documentId, input.expectedRevision)
    .first<{ revision: number; created_at: number }>();

  if (!updated) {
    const current = await db
      .prepare(`SELECT revision FROM documents WHERE workspace_hash = ? AND id = ?`)
      .bind(workspaceHash, documentId)
      .first<{ revision: number }>();
    if (!current) {
      fail(404, 'document_not_found', 'Document not found');
    }
    fail(
      409,
      'revision_conflict',
      'Document was modified concurrently; reload latest revision or save as a copy',
      { serverRevision: current.revision },
    );
  }

  const styleStmts = buildStyleSyncStatements(db, workspaceHash, documentId, input.markup, now);
  await runStatementsAtomically(db, styleStmts);

  return {
    id: documentId,
    title,
    subtitle,
    markup: input.markup,
    revision: updated.revision,
    createdAt: updated.created_at,
    updatedAt: now,
  };
}

export async function deleteDocument(
  db: D1Database,
  workspaceHash: string,
  documentId: string,
): Promise<void> {
  const existing = await db
    .prepare(`SELECT id FROM documents WHERE workspace_hash = ? AND id = ?`)
    .bind(workspaceHash, documentId)
    .first<{ id: string }>();
  if (!existing) fail(404, 'document_not_found', 'Document not found');

  await runStatementsAtomically(db, [
    db
      .prepare(`DELETE FROM style_samples WHERE workspace_hash = ? AND document_id = ?`)
      .bind(workspaceHash, documentId),
    db
      .prepare(`DELETE FROM workbench_entries WHERE workspace_hash = ? AND document_id = ?`)
      .bind(workspaceHash, documentId),
    db
      .prepare(`DELETE FROM documents WHERE workspace_hash = ? AND id = ?`)
      .bind(workspaceHash, documentId),
  ]);
}

export async function listStyleSamples(
  db: D1Database,
  workspaceHash: string,
  limit = 20,
): Promise<StyleSampleRow[]> {
  const res = await db
    .prepare(
      `SELECT id, document_id, block_id, ai_text, human_text, pinned, created_at, updated_at
       FROM style_samples
       WHERE workspace_hash = ? AND dismissed = 0
       ORDER BY pinned DESC, updated_at DESC
       LIMIT ?`,
    )
    .bind(workspaceHash, Math.min(Math.max(limit, 1), 50))
    .all<{
      id: string;
      document_id: string;
      block_id: string;
      ai_text: string;
      human_text: string;
      pinned: number;
      created_at: number;
      updated_at: number;
    }>();

  return (res.results ?? []).map((row) => ({
    id: row.id,
    documentId: row.document_id,
    blockId: row.block_id,
    aiText: row.ai_text,
    humanText: row.human_text,
    pinned: row.pinned === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

export async function toggleStyleSamplePin(
  db: D1Database,
  workspaceHash: string,
  sampleId: string,
  pinned: boolean,
): Promise<void> {
  const res = await db
    .prepare(
      `UPDATE style_samples
       SET pinned = ?, updated_at = ?
       WHERE workspace_hash = ? AND id = ? AND dismissed = 0`,
    )
    .bind(pinned ? 1 : 0, Date.now(), workspaceHash, sampleId)
    .run();
  if ((res.meta?.changes ?? 0) === 0) fail(404, 'style_sample_not_found', 'Style sample not found');
}

export async function deleteStyleSample(
  db: D1Database,
  workspaceHash: string,
  sampleId: string,
): Promise<void> {
  const res = await db
    .prepare(
      `UPDATE style_samples
       SET dismissed = 1, pinned = 0, updated_at = ?
       WHERE workspace_hash = ? AND id = ? AND dismissed = 0`,
    )
    .bind(Date.now(), workspaceHash, sampleId)
    .run();
  if ((res.meta?.changes ?? 0) === 0) fail(404, 'style_sample_not_found', 'Style sample not found');
}

export async function listWorkbenchEntries(
  db: D1Database,
  workspaceHash: string,
  documentId: string,
  blockId?: string,
): Promise<WorkbenchEntryRecord[]> {
  const query = blockId
    ? `SELECT id, document_id, block_id, block_text_hash, kind, prompt, payload_json, model, cost_nanos, created_at
       FROM workbench_entries
       WHERE workspace_hash = ? AND document_id = ? AND block_id = ?
       ORDER BY created_at DESC
       LIMIT 60`
    : `SELECT id, document_id, block_id, block_text_hash, kind, prompt, payload_json, model, cost_nanos, created_at
       FROM workbench_entries
       WHERE workspace_hash = ? AND document_id = ?
       ORDER BY created_at DESC
       LIMIT 150`;

  const stmt = blockId
    ? db.prepare(query).bind(workspaceHash, documentId, blockId)
    : db.prepare(query).bind(workspaceHash, documentId);

  const res = await stmt.all<{
    id: string;
    document_id: string;
    block_id: string;
    block_text_hash?: string;
    kind: 'research' | 'deduction' | 'dialogue' | 'audit';
    prompt: string;
    payload_json: string;
    model: string;
    cost_nanos: number;
    created_at: number;
  }>();

  return (res.results ?? []).map((row) => ({
    id: row.id,
    documentId: row.document_id,
    blockId: row.block_id,
    blockTextHash: row.block_text_hash ?? '',
    kind: row.kind,
    prompt: row.prompt,
    payload: JSON.parse(row.payload_json),
    model: row.model,
    costNanos: row.cost_nanos,
    createdAt: row.created_at,
  }));
}

export async function saveWorkbenchEntry(
  db: D1Database,
  workspaceHash: string,
  input: {
    documentId: string;
    blockId: string;
    blockTextHash?: string;
    kind: 'research' | 'deduction' | 'dialogue' | 'audit';
    prompt: string;
    payload: unknown;
    model: string;
    costNanos: number;
  },
): Promise<WorkbenchEntryRecord> {
  const id = randomId('wb');
  const now = Date.now();
  const blockTextHash = input.blockTextHash ?? '';
  const costNanos = Math.max(0, Math.round(input.costNanos));

  // Guard against late AI responses writing orphans after document deletion
  const res = await db
    .prepare(
      `INSERT INTO workbench_entries (id, workspace_hash, document_id, block_id, block_text_hash, kind, prompt, payload_json, model, cost_nanos, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM documents WHERE workspace_hash = ? AND id = ?)`,
    )
    .bind(
      id,
      workspaceHash,
      input.documentId,
      input.blockId,
      blockTextHash,
      input.kind,
      input.prompt.slice(0, 4000),
      JSON.stringify(input.payload),
      input.model.slice(0, 128),
      costNanos,
      now,
      workspaceHash,
      input.documentId,
    )
    .run();

  if ((res.meta?.changes ?? 0) === 0) {
    fail(404, 'document_not_found', 'Target document no longer exists');
  }

  return {
    id,
    documentId: input.documentId,
    blockId: input.blockId,
    blockTextHash,
    kind: input.kind,
    prompt: input.prompt,
    payload: input.payload,
    model: input.model,
    costNanos,
    createdAt: now,
  };
}
