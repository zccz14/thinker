import { fail, randomId } from './http';
import { extractStyleEdits, upgradeStoredMarkup, type ThinkerMarkupV2 } from './markup';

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

export async function listDocuments(db: D1Database, workspaceHash: string): Promise<DocumentSummary[]> {
  const result = await db
    .prepare(
      `SELECT id, title, subtitle, markup_json, revision, created_at, updated_at
       FROM documents
       WHERE workspace_hash = ?
       ORDER BY updated_at DESC
       LIMIT 50`,
    )
    .bind(workspaceHash)
    .all<{
      id: string;
      title: string;
      subtitle: string;
      markup_json: string;
      revision: number;
      created_at: number;
      updated_at: number;
    }>();

  return (result.results ?? []).map((row) => {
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

export async function createDocument(
  db: D1Database,
  workspaceHash: string,
  input: { title: string; subtitle?: string; markup: ThinkerMarkupV2 },
): Promise<DocumentRecord> {
  const id = randomId('doc');
  const now = Date.now();
  const title = input.title.trim().slice(0, 200) || 'Untitled Essay';
  const subtitle = (input.subtitle ?? '').trim().slice(0, 500);
  const markupJson = JSON.stringify(input.markup);

  await db
    .prepare(
      `INSERT INTO documents (id, workspace_hash, title, subtitle, markup_json, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
    )
    .bind(id, workspaceHash, title, subtitle, markupJson, now, now)
    .run();

  await syncStyleSamplesFromMarkup(db, workspaceHash, id, input.markup, now);

  return { id, title, subtitle, markup: input.markup, revision: 1, createdAt: now, updatedAt: now };
}

export async function updateDocument(
  db: D1Database,
  workspaceHash: string,
  documentId: string,
  input: { title: string; subtitle?: string; markup: ThinkerMarkupV2; expectedRevision?: number },
): Promise<DocumentRecord> {
  const existing = await getDocument(db, workspaceHash, documentId);
  if (!existing) fail(404, 'document_not_found', 'Document not found');

  const now = Date.now();
  const title = input.title.trim().slice(0, 200) || 'Untitled Essay';
  const subtitle = (input.subtitle ?? '').trim().slice(0, 500);
  const markupJson = JSON.stringify(input.markup);

  if (typeof input.expectedRevision === 'number') {
    const res = await db
      .prepare(
        `UPDATE documents
         SET title = ?, subtitle = ?, markup_json = ?, revision = revision + 1, updated_at = ?
         WHERE workspace_hash = ? AND id = ? AND revision = ?`,
      )
      .bind(title, subtitle, markupJson, now, workspaceHash, documentId, input.expectedRevision)
      .run();
    if ((res.meta?.changes ?? 0) === 0) {
      fail(409, 'revision_conflict', 'Document was modified concurrently; reload latest revision');
    }
  } else {
    await db
      .prepare(
        `UPDATE documents
         SET title = ?, subtitle = ?, markup_json = ?, revision = revision + 1, updated_at = ?
         WHERE workspace_hash = ? AND id = ?`,
      )
      .bind(title, subtitle, markupJson, now, workspaceHash, documentId)
      .run();
  }

  await syncStyleSamplesFromMarkup(db, workspaceHash, documentId, input.markup, now);

  return {
    id: documentId,
    title,
    subtitle,
    markup: input.markup,
    revision: existing.revision + 1,
    createdAt: existing.createdAt,
    updatedAt: now,
  };
}

export async function deleteDocument(
  db: D1Database,
  workspaceHash: string,
  documentId: string,
): Promise<void> {
  const res = await db
    .prepare(`DELETE FROM documents WHERE workspace_hash = ? AND id = ?`)
    .bind(workspaceHash, documentId)
    .run();
  if ((res.meta?.changes ?? 0) === 0) fail(404, 'document_not_found', 'Document not found');
  await db
    .prepare(`DELETE FROM workbench_entries WHERE workspace_hash = ? AND document_id = ?`)
    .bind(workspaceHash, documentId)
    .run();
}

export async function syncStyleSamplesFromMarkup(
  db: D1Database,
  workspaceHash: string,
  documentId: string,
  markup: ThinkerMarkupV2,
  now: number,
): Promise<void> {
  const edits = extractStyleEdits(markup);
  for (const edit of edits) {
    const id = randomId('sty');
    await db
      .prepare(
        `INSERT INTO style_samples (id, workspace_hash, document_id, block_id, ai_text, human_text, pinned, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
         ON CONFLICT (workspace_hash, document_id, block_id)
         DO UPDATE SET ai_text = excluded.ai_text, human_text = excluded.human_text, updated_at = excluded.updated_at`,
      )
      .bind(id, workspaceHash, documentId, edit.blockId, edit.aiText, edit.humanText, now, now)
      .run();
  }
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
       WHERE workspace_hash = ?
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
    .prepare(`UPDATE style_samples SET pinned = ?, updated_at = ? WHERE workspace_hash = ? AND id = ?`)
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
    .prepare(`DELETE FROM style_samples WHERE workspace_hash = ? AND id = ?`)
    .bind(workspaceHash, sampleId)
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
    ? `SELECT id, document_id, block_id, kind, prompt, payload_json, model, cost_nanos, created_at
       FROM workbench_entries
       WHERE workspace_hash = ? AND document_id = ? AND block_id = ?
       ORDER BY created_at DESC
       LIMIT 40`
    : `SELECT id, document_id, block_id, kind, prompt, payload_json, model, cost_nanos, created_at
       FROM workbench_entries
       WHERE workspace_hash = ? AND document_id = ?
       ORDER BY created_at DESC
       LIMIT 100`;

  const stmt = blockId
    ? db.prepare(query).bind(workspaceHash, documentId, blockId)
    : db.prepare(query).bind(workspaceHash, documentId);

  const res = await stmt.all<{
    id: string;
    document_id: string;
    block_id: string;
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
    kind: 'research' | 'deduction' | 'dialogue' | 'audit';
    prompt: string;
    payload: unknown;
    model: string;
    costNanos: number;
  },
): Promise<WorkbenchEntryRecord> {
  const id = randomId('wb');
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO workbench_entries (id, workspace_hash, document_id, block_id, kind, prompt, payload_json, model, cost_nanos, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      workspaceHash,
      input.documentId,
      input.blockId,
      input.kind,
      input.prompt.slice(0, 4000),
      JSON.stringify(input.payload),
      input.model.slice(0, 128),
      Math.max(0, Math.round(input.costNanos)),
      now,
    )
    .run();

  return {
    id,
    documentId: input.documentId,
    blockId: input.blockId,
    kind: input.kind,
    prompt: input.prompt,
    payload: input.payload,
    model: input.model,
    costNanos: Math.max(0, Math.round(input.costNanos)),
    createdAt: now,
  };
}
