import { describe, expect, it } from 'vitest';
import { createApp } from '../src/index';
import type { Env } from '../src/env';
import { extractResponsesOutputText } from '../src/norm';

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

/** Build a native OpenAI Responses API SSE stream (including a reasoning item to test strict isolation). */
function makeResponsesSse(options: {
  model: string;
  text: string;
  reasoning?: string;
  feeNanos: number;
}): Response {
  const frames: string[] = [];
  if (options.reasoning) {
    frames.push(
      `event: response.reasoning_text.delta\ndata: ${JSON.stringify({
        type: 'response.reasoning_text.delta',
        delta: options.reasoning,
      })}\n\n`,
    );
  }
  frames.push(
    `event: response.output_text.delta\ndata: ${JSON.stringify({
      type: 'response.output_text.delta',
      delta: options.text,
    })}\n\n`,
  );
  const output: unknown[] = [];
  if (options.reasoning) {
    output.push({
      id: 'rs_1',
      type: 'reasoning',
      status: 'completed',
      content: [{ type: 'reasoning_text', text: options.reasoning }],
    });
  }
  output.push({
    id: 'msg_1',
    type: 'message',
    status: 'completed',
    role: 'assistant',
    content: [{ type: 'output_text', text: options.text }],
  });
  frames.push(
    `event: response.completed\ndata: ${JSON.stringify({
      type: 'response.completed',
      cost_usd_nanos: options.feeNanos,
      norm: { fee_nanos: options.feeNanos },
      response: {
        id: 'resp_1',
        object: 'response',
        status: 'completed',
        model: options.model,
        output,
        usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150 },
      },
    })}\n\n`,
  );
  return new Response(frames.join(''), {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  });
}

describe('Thinker Worker API, OpenAI Responses Protocol & Soul Invariants', () => {
  const tokenA = 'tk_workspace_alpha_1234567890abcdef';
  const tokenB = 'tk_workspace_beta__0987654321fedcba';
  const normKey = 'sk-norm-test-secret-key-never-store-in-db';

  it('strictly excludes Responses reasoning items when extracting output message text', () => {
    const res = extractResponsesOutputText([
      {
        type: 'reasoning',
        content: [{ type: 'reasoning_text', text: 'We need to verify the claim... Source 1: ...' }],
      },
      {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: '{"verdictSummary":"简洁结论。"}' }],
      },
    ]);
    expect(res.hasReasoning).toBe(true);
    expect(res.text).toBe('{"verdictSummary":"简洁结论。"}');
    expect(res.text).not.toContain('We need to verify');
  });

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

    const crossRead = await app.request(
      `/api/documents/${created.document.id}`,
      { headers: { Authorization: `Bearer ${tokenB}` } },
      env,
    );
    expect(crossRead.status).toBe(404);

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

  it('calls Norm via POST /v1/responses (stream+store:false+text.format), keeps prose untouched, and never persists sk-norm key', async () => {
    const mock = createMockD1();
    const seenResponseBodies: Array<Record<string, unknown>> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/v1/chat/completions')) {
        throw new Error('Must use /v1/responses instead of /v1/chat/completions');
      }
      if (url.endsWith('/v1/models')) {
        return new Response(
          JSON.stringify({
            object: 'list',
            data: [{ id: 'gpt-5.2' }, { id: 'deepseek-search' }],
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
      if (url.endsWith('/v1/responses')) {
        const parsedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        seenResponseBodies.push(parsedBody);
        const instructions = String(parsedBody.instructions ?? '');
        expect(parsedBody.stream).toBe(true);
        expect(parsedBody.store).toBe(false);
        expect(parsedBody.text).toEqual({ format: { type: 'json_object' } });

        if (instructions.includes('empirical verification planner')) {
          return makeResponsesSse({
            model: 'gpt-5.2',
            reasoning: 'Let me plan two concise queries...',
            text: JSON.stringify({ queries: ['ai autocomplete writing rigor study'] }),
            feeNanos: 500_000,
          });
        }
        if (instructions.includes('empirical proof verifier')) {
          return makeResponsesSse({
            model: 'gpt-5.2',
            reasoning: 'We need to verify the claim across Source 1...',
            text: JSON.stringify({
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
            feeNanos: 1_200_000,
          });
        }
        return makeResponsesSse({
          model: 'gpt-5.2',
          reasoning: 'Deriving MECE branches...',
          text: JSON.stringify({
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
          feeNanos: 900_000,
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    const app = createApp({ fetcher: mockFetch });
    const env: Env = { DB: mock.db };

    const initialMarkup = {
      schema: 'thinker-markup/v2',
      blocks: [
        {
          id: 'b_claim',
          kind: 'hypothesis',
          depth: 0,
          text: 'Inline autocomplete degrades structural rigor in essays.',
          origin: 'human',
          updatedAt: '2026-12-24T00:00:00Z',
        },
        {
          id: 'b_edited',
          kind: 'explanation',
          depth: 1,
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
          model: 'gpt-5.2',
          lang: 'en',
        }),
      },
      env,
    );
    expect(researchRes.status).toBe(200);
    const researchJson = (await researchRes.json()) as {
      entry: { costNanos: number; payload: { verdictSummary: string; evidenceCards: Array<{ sourceUrl: string }> } };
    };
    expect(researchJson.entry.payload.evidenceCards).toHaveLength(1);
    expect(researchJson.entry.payload.evidenceCards[0].sourceUrl).toBe(
      'https://primary-data.example.org/report',
    );
    expect((researchJson.entry.payload.evidenceCards[0] as { adoptText?: string }).adoptText).toContain('68%');
    expect((researchJson.entry.payload.evidenceCards[0] as { sourceExcerpt?: string }).sourceExcerpt).toContain('Empirical finding: 68%');
    expect(researchJson.entry.payload.verdictSummary).toBe('Supported by primary data.');
    expect(researchJson.entry.costNanos).toBe(2_450_000);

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
          model: 'gpt-5.2',
          lang: 'en',
        }),
      },
      env,
    );
    expect(deduceRes.status).toBe(200);
    const deduceJson = (await deduceRes.json()) as {
      entry: { payload: { branches: Array<{ axis: string; candidateSnippet: string }> } };
    };
    expect(deduceJson.entry.payload.branches[0].axis).toBe('Axis A');
    expect(deduceJson.entry.payload.branches[0].candidateSnippet).toContain('side workbench');
    expect(
      seenResponseBodies.some((b) =>
        String(b.instructions ?? '').includes('Keep AI strictly outside the prose canvas.'),
      ),
    ).toBe(true);

    const afterDoc = (await (
      await app.request(
        `/api/documents/${created.document.id}`,
        { headers: { Authorization: `Bearer ${tokenA}` } },
        env,
      )
    ).json()) as { document: { markup: { blocks: Array<{ text: string }> } } };
    expect(afterDoc.document.markup.blocks).toHaveLength(2);
    expect(afterDoc.document.markup.blocks[0].text).toBe(
      'Inline autocomplete degrades structural rigor in essays.',
    );

    expect(mock.dumpAllText()).not.toContain(normKey);
    expect(mock.dumpAllText()).not.toContain('sk-norm-');
  });

  it('auto-detects Chinese article language under English UI and isolates deepseek-flash reasoning items natively', async () => {
    const mock = createMockD1();
    const seenInstructions: string[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/v1/models')) {
        return new Response(
          JSON.stringify({ object: 'list', data: [{ id: 'deepseek-flash' }, { id: 'deepseek-search' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/v1/web-search')) {
        return new Response(
          JSON.stringify({
            model: 'deepseek-search',
            sources: [
              {
                url: 'https://docs.example.cn/feishu-notion',
                title: '飞书云文档与 Notion 定位分析',
                snippet: '两者核心解决多人协作、权限管理与云端内容托管问题。',
              },
            ],
            norm: { fee_nanos: 750_000 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/v1/responses')) {
        const parsedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        const instructions = String(parsedBody.instructions ?? '');
        seenInstructions.push(instructions);

        if (instructions.includes('联网检索词规划器')) {
          return makeResponsesSse({
            model: 'deepseek-flash',
            reasoning: 'We need Chinese queries for Feishu and Notion...',
            text: JSON.stringify({ queries: ['飞书云文档 定位 协作', 'Notion 托管 协作'] }),
            feeNanos: 200_000,
          });
        }
        if (instructions.includes('联网求证核验器')) {
          // Return native non-streaming JSON Responses payload with a giant reasoning item + concise Chinese message item
          return new Response(
            JSON.stringify({
              id: 'resp_ds_1',
              object: 'response',
              status: 'completed',
              model: 'deepseek-flash',
              output: [
                {
                  id: 'rs_ds_1',
                  type: 'reasoning',
                  status: 'completed',
                  content: [
                    {
                      type: 'reasoning_text',
                      text: 'We need to verify the claim: Notion/Feishu docs mainly solve cloud collaboration. Source 1: ...',
                    },
                  ],
                },
                {
                  id: 'msg_ds_1',
                  type: 'message',
                  status: 'completed',
                  role: 'assistant',
                  content: [
                    {
                      type: 'output_text',
                      text: JSON.stringify({
                        verdictSummary: '证据支持该判断：两者核心面向云端多人协作与文档托管，而非深度论证。',
                        confidence: 'high',
                        evidenceCards: [
                          {
                            verdict: 'supports',
                            headline: '核心能力聚焦多人协作与权限托管',
                            dataPoint: '支持实时协同、权限与知识库托管',
                            analysis: '与节点论断一致。',
                            sourceTitle: '飞书云文档与 Notion 定位分析',
                            sourceUrl: 'https://docs.example.cn/feishu-notion',
                          },
                        ],
                        blindSpots: ['缺少个人长文论证场景的对比数据'],
                        followUpQuestions: ['协作文档的哪些设计会干扰深度思考？'],
                        candidateSnippet: '飞书云文档与 Notion 的主战场是多人协作与云端托管。',
                      }),
                    },
                  ],
                },
              ],
              usage: { input_tokens: 200, output_tokens: 120, total_tokens: 320 },
              norm: { fee_nanos: 500_000 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    const app = createApp({ fetcher: mockFetch });
    const env: Env = { DB: mock.db };

    const created = (await (
      await app.request(
        '/api/documents',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: '思考工具与云文档的区别',
            markup: {
              schema: 'thinker-markup/v2',
              blocks: [
                {
                  id: 'b_zh',
                  kind: 'hypothesis',
                  depth: 0,
                  text: 'Notion / 飞书云文档主要要解决的是云文档协作，托管的问题，而不是深度思考的论证工具。',
                  origin: 'human',
                  updatedAt: '2026-12-24T00:00:00Z',
                },
              ],
            },
          }),
        },
        env,
      )
    ).json()) as { document: { id: string } };

    const res = await app.request(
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
          blockId: 'b_zh',
          model: 'deepseek-flash',
          lang: 'en',
        }),
      },
      env,
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      entry: { payload: { verdictSummary: string; evidenceCards: Array<{ sourceUrl: string }> } };
    };
    expect(seenInstructions.some((s) => s.includes('联网求证核验器'))).toBe(true);
    expect(json.entry.payload.verdictSummary).toContain('证据支持该判断');
    expect(json.entry.payload.verdictSummary).not.toContain('We need to verify');
    expect(mock.dumpAllText()).not.toContain('We need to verify');
    expect(json.entry.payload.evidenceCards).toHaveLength(1);
  });

  it('refuses to persist raw chain-of-thought when both primary and repair passes fail', async () => {
    const mock = createMockD1();
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/v1/models')) {
        return new Response(JSON.stringify({ object: 'list', data: [{ id: 'deepseek-flash' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/v1/responses')) {
        return makeResponsesSse({
          model: 'deepseek-flash',
          text: 'We need to verify the claim: Source 1: ... Source 2: ... (truncated)',
          feeNanos: 100_000,
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const app = createApp({ fetcher: mockFetch });
    const env: Env = { DB: mock.db };

    const created = (await (
      await app.request(
        '/api/documents',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: '测试防泄漏',
            markup: {
              schema: 'thinker-markup/v2',
              blocks: [
                {
                  id: 'b_1',
                  kind: 'hypothesis',
                  depth: 0,
                  text: '这是一个中文命题。',
                  origin: 'human',
                  updatedAt: '2026-12-24T00:00:00Z',
                },
              ],
            },
          }),
        },
        env,
      )
    ).json()) as { document: { id: string } };

    const res = await app.request(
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
          blockId: 'b_1',
          model: 'deepseek-flash',
          lang: 'zh',
        }),
      },
      env,
    );

    expect(res.status).toBe(502);
    expect(mock.dumpAllText()).not.toContain('We need to verify');
  });
});
