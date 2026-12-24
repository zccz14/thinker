import { describe, expect, it } from 'vitest';
import { createApp } from '../src/index';
import type { Env } from '../src/env';

/**
 * Minimal in-memory D1 simulator covering Thinker's parameterized queries
 * so integration tests validate tenant isolation, CAS revisions, style extraction,
 * and Soul anti-examples without external dependencies.
 */
function createMockD1(): { db: D1Database; dumpAllText: () => string } {
  const docs = new Map<string, Record<string, unknown>>();
  const workbench = new Map<string, Record<string, unknown>>();
  const styles = new Map<string, Record<string, unknown>>();

  const execQuery = (sql: string, args: unknown[]) => {
    const s = sql.replace(/\s+/g, ' ').trim();

    if (s.startsWith('SELECT id, title, subtitle, markup_json, revision, created_at, updated_at FROM documents WHERE workspace_hash = ? ORDER BY')) {
      const [ws] = args;
      const results = [...docs.values()]
        .filter((d) => d.workspace_hash === ws)
        .sort((a, b) => Number(b.updated_at) - Number(a.updated_at));
      return { results, meta: { changes: 0 } };
    }

    if (s.startsWith('SELECT id, title, subtitle, markup_json, revision, created_at, updated_at FROM documents WHERE workspace_hash = ? AND id = ?')) {
      const [ws, id] = args;
      const row = docs.get(String(id));
      const results = row && row.workspace_hash === ws ? [row] : [];
      return { results, meta: { changes: 0 } };
    }

    if (s.startsWith('INSERT INTO documents')) {
      const [id, workspace_hash, title, subtitle, markup_json, created_at, updated_at] = args;
      docs.set(String(id), {
        id,
        workspace_hash,
        title,
        subtitle,
        markup_json,
        revision: 1,
        created_at,
        updated_at,
      });
      return { results: [], meta: { changes: 1 } };
    }

    if (s.startsWith('UPDATE documents SET title = ?') && s.includes('AND revision = ?')) {
      const [title, subtitle, markup_json, updated_at, ws, id, expectedRev] = args;
      const row = docs.get(String(id));
      if (!row || row.workspace_hash !== ws || row.revision !== expectedRev) {
        return { results: [], meta: { changes: 0 } };
      }
      docs.set(String(id), {
        ...row,
        title,
        subtitle,
        markup_json,
        revision: Number(row.revision) + 1,
        updated_at,
      });
      return { results: [], meta: { changes: 1 } };
    }

    if (s.startsWith('UPDATE documents SET title = ?')) {
      const [title, subtitle, markup_json, updated_at, ws, id] = args;
      const row = docs.get(String(id));
      if (!row || row.workspace_hash !== ws) return { results: [], meta: { changes: 0 } };
      docs.set(String(id), {
        ...row,
        title,
        subtitle,
        markup_json,
        revision: Number(row.revision) + 1,
        updated_at,
      });
      return { results: [], meta: { changes: 1 } };
    }

    if (s.startsWith('DELETE FROM documents')) {
      const [ws, id] = args;
      const row = docs.get(String(id));
      if (!row || row.workspace_hash !== ws) return { results: [], meta: { changes: 0 } };
      docs.delete(String(id));
      return { results: [], meta: { changes: 1 } };
    }

    if (s.startsWith('DELETE FROM workbench_entries')) {
      const [ws, docId] = args;
      let changes = 0;
      for (const [k, v] of workbench.entries()) {
        if (v.workspace_hash === ws && v.document_id === docId) {
          workbench.delete(k);
          changes += 1;
        }
      }
      return { results: [], meta: { changes } };
    }

    if (s.startsWith('INSERT INTO style_samples')) {
      const [id, workspace_hash, document_id, block_id, ai_text, human_text, created_at, updated_at] = args;
      const key = `${workspace_hash}:${document_id}:${block_id}`;
      const prev = styles.get(key);
      styles.set(key, {
        id: prev ? prev.id : id,
        workspace_hash,
        document_id,
        block_id,
        ai_text,
        human_text,
        pinned: prev ? prev.pinned : 0,
        created_at: prev ? prev.created_at : created_at,
        updated_at,
      });
      return { results: [], meta: { changes: 1 } };
    }

    if (s.startsWith('SELECT id, document_id, block_id, ai_text, human_text, pinned, created_at, updated_at FROM style_samples')) {
      const [ws, limit] = args;
      const results = [...styles.values()]
        .filter((r) => r.workspace_hash === ws)
        .sort((a, b) => Number(b.pinned) - Number(a.pinned) || Number(b.updated_at) - Number(a.updated_at))
        .slice(0, Number(limit));
      return { results, meta: { changes: 0 } };
    }

    if (s.startsWith('INSERT INTO workbench_entries')) {
      const [id, workspace_hash, document_id, block_id, kind, prompt, payload_json, model, cost_nanos, created_at] = args;
      workbench.set(String(id), {
        id,
        workspace_hash,
        document_id,
        block_id,
        kind,
        prompt,
        payload_json,
        model,
        cost_nanos,
        created_at,
      });
      return { results: [], meta: { changes: 1 } };
    }

    if (s.startsWith('SELECT id, document_id, block_id, kind, prompt, payload_json, model, cost_nanos, created_at FROM workbench_entries')) {
      const [ws, docId, blockId] = args;
      const results = [...workbench.values()]
        .filter((w) => w.workspace_hash === ws && w.document_id === docId && (!blockId || w.block_id === blockId))
        .sort((a, b) => Number(b.created_at) - Number(a.created_at));
      return { results, meta: { changes: 0 } };
    }

    throw new Error(`Unhandled mock SQL: ${s}`);
  };

  const db = {
    prepare(sql: string) {
      let bound: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          bound = args;
          return stmt;
        },
        async all() {
          return execQuery(sql, bound);
        },
        async first() {
          const { results } = execQuery(sql, bound);
          return results[0] ?? null;
        },
        async run() {
          return execQuery(sql, bound);
        },
      };
      return stmt;
    },
  } as unknown as D1Database;

  return {
    db,
    dumpAllText: () =>
      JSON.stringify({
        docs: [...docs.values()],
        workbench: [...workbench.values()],
        styles: [...styles.values()],
      }),
  };
}

describe('Thinker Worker API & Soul Invariants', () => {
  const tokenA = 'tk_workspace_alpha_1234567890abcdef';
  const tokenB = 'tk_workspace_beta__0987654321fedcba';
  const normKey = 'sk-norm-test-secret-key-never-store-in-db';

  it('enforces tenant isolation (404 cross-tenant) and CAS revision protection', async () => {
    const mock = createMockD1();
    const app = createApp();
    const env: Env = { DB: mock.db };

    const createRes = await app.request(
      '/api/documents',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenA}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          title: 'Private Essay',
          markup: {
            schema: 'thinker-markup/v2',
            blocks: [{ id: 'b1', kind: 'hypothesis', depth: 0, text: 'Only tenant A sees this', origin: 'human', updatedAt: '2026-12-24T00:00:00Z' }],
          },
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { document: { id: string; revision: number } };

    // Cross-tenant read returns 404
    const crossRead = await app.request(
      `/api/documents/${created.document.id}`,
      { headers: { Authorization: `Bearer ${tokenB}` } },
      env,
    );
    expect(crossRead.status).toBe(404);

    // Stale CAS revision returns 409
    const staleUpdate = await app.request(
      `/api/documents/${created.document.id}`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${tokenA}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          title: 'Stale',
          expectedRevision: 99,
          markup: {
            schema: 'thinker-markup/v2',
            blocks: [{ id: 'b1', kind: 'hypothesis', depth: 0, text: 'x', origin: 'human', updatedAt: '2026-12-24T00:00:00Z' }],
          },
        }),
      },
      env,
    );
    expect(staleUpdate.status).toBe(409);
  });

  it('keeps prose strictly untouched during AI research & deduction, injects style edits, and never persists sk-norm key', async () => {
    const mock = createMockD1();
    const seenChatBodies: string[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/v1/models')) {
        return new Response(
          JSON.stringify({
            object: 'list',
            data: [{ id: 'gpt-4o' }, { id: 'deepseek-search' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/v1/web-search')) {
        return new Response(
          JSON.stringify({
            model: 'deepseek-search',
            sources: [
              {
                url: 'https://primary-data.example.org/report',
                title: 'Primary Report 2026',
                snippet: 'Empirical finding: 68% of essays lost structural rigor under inline autocomplete.',
              },
            ],
            norm: { fee_nanos: 750_000 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/v1/chat/completions')) {
        const rawBody = String(init?.body ?? '');
        seenChatBodies.push(rawBody);
        if (rawBody.includes('empirical verification planner')) {
          return new Response(
            JSON.stringify({
              model: 'gpt-4o',
              choices: [{ message: { content: JSON.stringify({ queries: ['ai autocomplete writing rigor study'] }) } }],
              norm: { fee_nanos: 500_000 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (rawBody.includes('empirical proof verifier')) {
          return new Response(
            JSON.stringify({
              model: 'gpt-4o',
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      verdictSummary: 'Supported by primary data.',
                      confidence: 'high',
                      evidenceCards: [
                        {
                          verdict: 'supports',
                          headline: 'Structural rigor drops under inline autocomplete',
                          dataPoint: '68%',
                          analysis: 'Matches the author hypothesis.',
                          sourceTitle: 'Primary Report 2026',
                          sourceUrl: 'https://primary-data.example.org/report',
                        },
                        {
                          verdict: 'challenges',
                          headline: 'Hallucinated link should be dropped',
                          dataPoint: '0%',
                          analysis: 'Fake',
                          sourceTitle: 'Fake',
                          sourceUrl: 'https://fake.example.invalid/404',
                        },
                      ],
                      blindSpots: ['Sample size details'],
                      followUpQuestions: ['Does domain expertise change the effect?'],
                      candidateSnippet: 'A 2026 empirical report found 68% of inline-assisted drafts suffered structural drift.',
                    }),
                  },
                },
              ],
              norm: { fee_nanos: 1_200_000 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            model: 'gpt-4o',
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    coreTension: 'Speed vs Authorship',
                    framingNote: 'Three orthogonal axes',
                    branches: [
                      {
                        id: 'br_1',
                        title: 'Isolation Path',
                        hypothesis: 'Keep AI outside the canvas',
                        reasoningChain: ['Step 1', 'Step 2'],
                        assumptions: ['Author wants depth'],
                        blindSpot: 'Slower first draft',
                        falsificationTest: 'Compare essay retention after 30 days',
                        candidateSnippet: 'Isolating AI in a side workbench preserves authorship.',
                      },
                    ],
                    missingVariables: ['Editing latency'],
                  }),
                },
              },
            ],
            norm: { fee_nanos: 900_000 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    const app = createApp({ fetcher: mockFetch });
    const env: Env = { DB: mock.db };

    // 1. Create document with one human block + one human-edited AI block (creates style sample)
    const initialMarkup = {
      schema: 'thinker-markup/v2',
      blocks: [
        {
          id: 'b_claim',
          kind: 'hypothesis', depth: 0,
          text: 'Inline autocomplete degrades structural rigor in essays.',
          origin: 'human',
          updatedAt: '2026-12-24T00:00:00Z',
        },
        {
          id: 'b_edited',
          kind: 'explanation', depth: 1,
          text: 'Keep AI strictly outside the prose canvas.',
          origin: 'human_edited_ai',
          aiSource: {
            originalText: 'It is advisable to maintain a clear separation between AI suggestions and the main document editor.',
            workbenchKind: 'deduction',
            adoptedAt: '2026-12-24T00:00:00Z',
          },
          updatedAt: '2026-12-24T00:00:00Z',
        },
      ],
    };

    const created = (await (
      await app.request(
        '/api/documents',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: 'Deep Writing', markup: initialMarkup }),
        },
        env,
      )
    ).json()) as { document: { id: string } };

    // 2. Run live web research on b_claim
    const researchRes = await app.request(
      '/api/ai/research',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenA}`,
          'X-Norm-Api-Key': normKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          documentId: created.document.id,
          blockId: 'b_claim',
          model: 'gpt-4o',
          lang: 'en',
        }),
      },
      env,
    );
    expect(researchRes.status).toBe(200);
    const researchJson = (await researchRes.json()) as {
      entry: { costNanos: number; payload: { evidenceCards: Array<{ sourceUrl: string }> } };
    };
    // Grounding verified: only real Norm search URL survived, hallucinated URL stripped
    expect(researchJson.entry.payload.evidenceCards).toHaveLength(1);
    expect(researchJson.entry.payload.evidenceCards[0].sourceUrl).toBe(
      'https://primary-data.example.org/report',
    );
    expect(researchJson.entry.costNanos).toBe(2_450_000);

    // 3. Run deduction and verify style calibration sample was injected into prompt
    const deduceRes = await app.request(
      '/api/ai/deduce',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenA}`,
          'X-Norm-Api-Key': normKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          documentId: created.document.id,
          blockId: 'b_claim',
          model: 'gpt-4o',
          lang: 'en',
        }),
      },
      env,
    );
    expect(deduceRes.status).toBe(200);
    expect(seenChatBodies.some((b) => b.includes('Keep AI strictly outside the prose canvas.'))).toBe(true);

    // 4. Verify Soul #1: Prose in D1 was NEVER altered by AI calls
    const afterDoc = (await (
      await app.request(`/api/documents/${created.document.id}`, {
        headers: { Authorization: `Bearer ${tokenA}` },
      }, env)
    ).json()) as { document: { markup: { blocks: Array<{ text: string }> } } };
    expect(afterDoc.document.markup.blocks).toHaveLength(2);
    expect(afterDoc.document.markup.blocks[0].text).toBe(
      'Inline autocomplete degrades structural rigor in essays.',
    );

    // 5. Verify Soul #7 Anti-Example: sk-norm API key NEVER appears anywhere in D1
    expect(mock.dumpAllText()).not.toContain(normKey);
    expect(mock.dumpAllText()).not.toContain('sk-norm-');
  });
});
