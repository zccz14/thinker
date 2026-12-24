import { Hono } from 'hono';
import { requireWorkspaceHash } from '../auth';
import { MAX_JSON_BODY_BYTES, type Env } from '../env';
import { fail, readJsonBody } from '../http';
import { computeDocumentStats, exportCleanMarkdown, parseMarkup } from '../markup';
import {
  createDocument,
  deleteDocument,
  deleteStyleSample,
  getDocument,
  listDocuments,
  listStyleSamples,
  listWorkbenchEntries,
  toggleStyleSamplePin,
  updateDocument,
} from '../store';

export const documentRoutes = new Hono<{ Bindings: Env }>();

documentRoutes.get('/documents', async (c) => {
  const workspaceHash = await requireWorkspaceHash(c.req.raw);
  const items = await listDocuments(c.env.DB, workspaceHash);
  return c.json({ items });
});

documentRoutes.post('/documents', async (c) => {
  const workspaceHash = await requireWorkspaceHash(c.req.raw);
  const body = await readJsonBody<{ title?: unknown; subtitle?: unknown; markup?: unknown }>(
    c.req.raw,
    MAX_JSON_BODY_BYTES,
  );
  const title = typeof body.title === 'string' ? body.title : 'Untitled Essay';
  const subtitle = typeof body.subtitle === 'string' ? body.subtitle : '';
  const markup = parseMarkup(body.markup);
  const doc = await createDocument(c.env.DB, workspaceHash, { title, subtitle, markup });
  return c.json({ document: doc, stats: computeDocumentStats(doc.markup) }, 201);
});

documentRoutes.get('/documents/:id', async (c) => {
  const workspaceHash = await requireWorkspaceHash(c.req.raw);
  const doc = await getDocument(c.env.DB, workspaceHash, c.req.param('id'));
  if (!doc) fail(404, 'document_not_found', 'Document not found');
  const workbench = await listWorkbenchEntries(c.env.DB, workspaceHash, doc.id);
  return c.json({ document: doc, stats: computeDocumentStats(doc.markup), workbench });
});

documentRoutes.put('/documents/:id', async (c) => {
  const workspaceHash = await requireWorkspaceHash(c.req.raw);
  const body = await readJsonBody<{
    title?: unknown;
    subtitle?: unknown;
    markup?: unknown;
    expectedRevision?: unknown;
  }>(c.req.raw, MAX_JSON_BODY_BYTES);
  const title = typeof body.title === 'string' ? body.title : 'Untitled Essay';
  const subtitle = typeof body.subtitle === 'string' ? body.subtitle : '';
  const markup = parseMarkup(body.markup);
  const expectedRevision =
    typeof body.expectedRevision === 'number' && Number.isInteger(body.expectedRevision)
      ? body.expectedRevision
      : undefined;

  const doc = await updateDocument(c.env.DB, workspaceHash, c.req.param('id'), {
    title,
    subtitle,
    markup,
    expectedRevision,
  });
  return c.json({ document: doc, stats: computeDocumentStats(doc.markup) });
});

documentRoutes.delete('/documents/:id', async (c) => {
  const workspaceHash = await requireWorkspaceHash(c.req.raw);
  await deleteDocument(c.env.DB, workspaceHash, c.req.param('id'));
  return c.json({ deleted: true });
});

documentRoutes.get('/documents/:id/export/markdown', async (c) => {
  const workspaceHash = await requireWorkspaceHash(c.req.raw);
  const doc = await getDocument(c.env.DB, workspaceHash, c.req.param('id'));
  if (!doc) fail(404, 'document_not_found', 'Document not found');
  return c.json({
    title: doc.title,
    revision: doc.revision,
    markdown: exportCleanMarkdown(doc.title, doc.subtitle, doc.markup),
  });
});

documentRoutes.get('/documents/:id/workbench', async (c) => {
  const workspaceHash = await requireWorkspaceHash(c.req.raw);
  const doc = await getDocument(c.env.DB, workspaceHash, c.req.param('id'));
  if (!doc) fail(404, 'document_not_found', 'Document not found');
  const blockId = c.req.query('blockId')?.trim() || undefined;
  const items = await listWorkbenchEntries(c.env.DB, workspaceHash, doc.id, blockId);
  return c.json({ items });
});

documentRoutes.get('/style-samples', async (c) => {
  const workspaceHash = await requireWorkspaceHash(c.req.raw);
  const items = await listStyleSamples(c.env.DB, workspaceHash, 30);
  return c.json({ items });
});

documentRoutes.patch('/style-samples/:id', async (c) => {
  const workspaceHash = await requireWorkspaceHash(c.req.raw);
  const body = await readJsonBody<{ pinned?: unknown }>(c.req.raw, 4096);
  if (typeof body.pinned !== 'boolean') fail(400, 'invalid_pinned', 'pinned must be a boolean');
  await toggleStyleSamplePin(c.env.DB, workspaceHash, c.req.param('id'), body.pinned);
  return c.json({ ok: true });
});

documentRoutes.delete('/style-samples/:id', async (c) => {
  const workspaceHash = await requireWorkspaceHash(c.req.raw);
  await deleteStyleSample(c.env.DB, workspaceHash, c.req.param('id'));
  return c.json({ deleted: true });
});
