import { describe, expect, it } from 'vitest';
import { hashBlockText, HttpError } from '../src/http';
import type { ThinkerMarkup } from '../src/markup';
import {
  createDocument,
  deleteDocument,
  deleteStyleSample,
  getDocument,
  listDocuments,
  listStyleSamples,
  listWorkbenchEntries,
  saveWorkbenchEntry,
  updateDocument,
} from '../src/store';
import { createSqliteD1 } from './sqlite-d1';

const WS_A = 'ws_hash_alpha_00000000000000000000000000000000000000000000000000';

function makeMarkup(blocks: ThinkerMarkup['blocks']): ThinkerMarkup {
  return { schema: 'thinker-markup/v3', blocks };
}

describe('D1 Store on real SQLite migrations', () => {
  it('enforces atomic CAS revision checks and reports currentRevision on 409', async () => {
    const { db } = createSqliteD1();
    const doc = await createDocument(db, WS_A, {
      title: 'CAS Test',
      subtitle: 'Boundary',
      markup: makeMarkup([
        {
          id: 'b1',
          kind: 'question',
          depth: 0,
          text: 'Does CAS reject stale writes?',
          origin: 'human',
          updatedAt: new Date().toISOString(),
        },
      ]),
    });
    expect(doc.revision).toBe(1);

    const updated = await updateDocument(db, WS_A, doc.id, {
      title: 'CAS Test v2',
      subtitle: 'Boundary',
      markup: doc.markup,
      expectedRevision: 1,
    });
    expect(updated.revision).toBe(2);

    await expect(
      updateDocument(db, WS_A, doc.id, {
        title: 'Stale Overwrite Attempt',
        subtitle: 'Boundary',
        markup: doc.markup,
        expectedRevision: 1,
      }),
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof HttpError &&
        err.status === 409 &&
        err.code === 'revision_conflict' &&
        (err.details as { serverRevision?: number } | undefined)?.serverRevision === 2
      );
    });
  });

  it('cascades deletion across documents, workbench_entries, and style_samples atomically', async () => {
    const { db, raw } = createSqliteD1();
    const now = new Date().toISOString();
    const doc = await createDocument(db, WS_A, {
      title: 'Cascade Doc',
      subtitle: '',
      markup: makeMarkup([
        {
          id: 'b_edit',
          kind: 'claim',
          depth: 1,
          text: 'Short plain rewrite by the author replacing AI jargon completely.',
          origin: 'human_edited_ai',
          aiSource: {
            originalText:
              'By leveraging comprehensive structural abstractions, writers seamlessly elevate analytical clarity.',
            workbenchKind: 'deduction',
            adoptedAt: now,
          },
          updatedAt: now,
        },
      ]),
    });

    await saveWorkbenchEntry(db, WS_A, {
      documentId: doc.id,
      blockId: 'b_edit',
      blockTextHash: hashBlockText('Short plain rewrite'),
      kind: 'deduction',
      prompt: 'test',
      payload: { ok: true },
      model: 'gpt-5.2',
      costNanos: 1000,
    });

    expect((await listStyleSamples(db, WS_A)).length).toBe(1);
    expect((await listWorkbenchEntries(db, WS_A, doc.id)).length).toBe(1);

    await deleteDocument(db, WS_A, doc.id);

    expect(await getDocument(db, WS_A, doc.id)).toBeNull();
    expect((await listStyleSamples(db, WS_A)).length).toBe(0);
    const wbCount = (
      raw.prepare('SELECT COUNT(*) as c FROM workbench_entries WHERE document_id = ?').get(doc.id) as {
        c: number;
      }
    ).c;
    const styleCount = (
      raw.prepare('SELECT COUNT(*) as c FROM style_samples WHERE document_id = ?').get(doc.id) as {
        c: number;
      }
    ).c;
    expect(wbCount).toBe(0);
    expect(styleCount).toBe(0);

    // Late AI save after delete must fail 404 and leave zero orphans
    await expect(
      saveWorkbenchEntry(db, WS_A, {
        documentId: doc.id,
        blockId: 'b_edit',
        kind: 'research',
        prompt: 'late',
        payload: {},
        model: 'gpt-5.2',
        costNanos: 0,
      }),
    ).rejects.toSatisfy((err: unknown) => err instanceof HttpError && err.status === 404);
  });

  it('keeps deleted style samples dismissed on re-save and prunes reverted or removed blocks', async () => {
    const { db } = createSqliteD1();
    const now = new Date().toISOString();
    const editedBlock: ThinkerMarkup['blocks'][number] = {
      id: 'b_style',
      kind: 'claim',
      depth: 1,
      text: 'Plain sentence written directly by the author after stripping AI fluff.',
      origin: 'human_edited_ai',
      aiSource: {
        originalText:
          'In essence, it is worth noting that the paradigm fundamentally transforms workflows.',
        workbenchKind: 'deduction',
        adoptedAt: now,
      },
      updatedAt: now,
    };

    const doc = await createDocument(db, WS_A, {
      title: 'Style Persistence',
      subtitle: '',
      markup: makeMarkup([editedBlock]),
    });

    const samples1 = await listStyleSamples(db, WS_A);
    expect(samples1.length).toBe(1);
    const initialUpdatedAt = samples1[0].updatedAt;

    // Saving unchanged text should NOT bump style sample updated_at
    await updateDocument(db, WS_A, doc.id, {
      title: 'Style Persistence Renamed',
      subtitle: '',
      markup: makeMarkup([editedBlock]),
      expectedRevision: 1,
    });
    const samplesAfterRename = await listStyleSamples(db, WS_A);
    expect(samplesAfterRename[0].updatedAt).toBe(initialUpdatedAt);

    // Deleting the sample soft-dismisses it so future saves NEVER resurrect it
    await deleteStyleSample(db, WS_A, samples1[0].id);
    expect((await listStyleSamples(db, WS_A)).length).toBe(0);

    await updateDocument(db, WS_A, doc.id, {
      title: 'Style Persistence v3',
      subtitle: '',
      markup: makeMarkup([{ ...editedBlock, text: 'Another author edit on the dismissed block.' }]),
      expectedRevision: 2,
    });
    expect((await listStyleSamples(db, WS_A)).length).toBe(0);

    // New edited block appears, then disappears when block is deleted from document
    const doc2 = await createDocument(db, WS_A, {
      title: 'Prune Test',
      subtitle: '',
      markup: makeMarkup([
        {
          ...editedBlock,
          id: 'b_prune',
        },
        {
          id: 'b_keep',
          kind: 'question',
          depth: 0,
          text: 'Keep me?',
          origin: 'human',
          updatedAt: now,
        },
      ]),
    });
    expect((await listStyleSamples(db, WS_A)).length).toBe(1);

    await updateDocument(db, WS_A, doc2.id, {
      title: 'Prune Test',
      subtitle: '',
      markup: makeMarkup([
        {
          id: 'b_keep',
          kind: 'question',
          depth: 0,
          text: 'Keep me?',
          origin: 'human',
          updatedAt: now,
        },
      ]),
      expectedRevision: 1,
    });
    expect((await listStyleSamples(db, WS_A)).length).toBe(0);
  });

  it('isolates sample essays (skipStyleSync) from style memory and paginates documents via keyset cursor', async () => {
    const { db } = createSqliteD1();
    const now = new Date().toISOString();
    await createDocument(db, WS_A, {
      title: 'Sample Proof',
      subtitle: '',
      skipStyleSync: true,
      markup: makeMarkup([
        {
          id: 'b_sample',
          kind: 'claim',
          depth: 1,
          text: 'Sample human rewrite should not pollute real author style memory.',
          origin: 'human_edited_ai',
          aiSource: {
            originalText: 'Sample verbose AI draft text that should never enter style memory.',
            workbenchKind: 'deduction',
            adoptedAt: now,
          },
          updatedAt: now,
        },
      ]),
    });
    expect((await listStyleSamples(db, WS_A)).length).toBe(0);

    // Create 5 more documents and paginate with limit=2
    for (let i = 0; i < 5; i += 1) {
      await createDocument(db, WS_A, {
        title: `Doc ${i}`,
        subtitle: '',
        markup: makeMarkup([
          {
            id: `q_${i}`,
            kind: 'question',
            depth: 0,
            text: `Question ${i}?`,
            origin: 'human',
            updatedAt: now,
          },
        ]),
      });
    }

    const collected: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await listDocuments(db, WS_A, { limit: 2, cursor: cursor ?? undefined });
      for (const item of page.items) collected.push(item.id);
      cursor = page.nextCursor;
    } while (cursor);

    expect(collected.length).toBe(6);
    expect(new Set(collected).size).toBe(6);
  });

  it('upgrades legacy thinker-markup/v2 rows stored in SQLite seamlessly to v3 on read', async () => {
    const { db } = createSqliteD1();
    const now = Date.now();
    const legacyV2 = JSON.stringify({
      schema: 'thinker-markup/v2',
      blocks: [
        { id: 'b_q', kind: 'question', depth: 0, text: 'Why?', origin: 'human', updatedAt: '' },
        { id: 'b_h', kind: 'hypothesis', depth: 0, text: 'Because X.', origin: 'human', updatedAt: '' },
        { id: 'b_e', kind: 'evidence', depth: 1, text: 'Data Y.', origin: 'human', updatedAt: '' },
        { id: 'b_o', kind: 'open', depth: 0, text: 'What about Z?', origin: 'human', updatedAt: '' },
      ],
    });
    await db
      .prepare(
        `INSERT INTO documents (id, workspace_hash, title, subtitle, markup_json, revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .bind('doc_legacy_v2', WS_A, 'Legacy V2', '', legacyV2, now, now)
      .run();

    const loaded = await getDocument(db, WS_A, 'doc_legacy_v2');
    expect(loaded).not.toBeNull();
    expect(loaded!.markup.schema).toBe('thinker-markup/v3');
    expect(loaded!.markup.blocks.map((b) => b.kind)).toEqual(['question', 'claim', 'fact', 'question']);
  });
});
