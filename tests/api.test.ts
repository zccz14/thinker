import { createSqliteD1 } from './sqlite-d1';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/index';
import type { Env } from '../src/env';
import { extractResponsesOutputText } from '../src/norm';

function createMockD1(): { db: D1Database; dumpAllText: () => string } {
  const { db, raw } = createSqliteD1();
  return {
    db,
    dumpAllText: () =>
      JSON.stringify({
        docs: raw.prepare('SELECT * FROM documents').all(),
        workbench: raw.prepare('SELECT * FROM workbench_entries').all(),
        styles: raw.prepare('SELECT * FROM style_samples').all(),
      }),
  };
}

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
            schema: 'thinker-markup/v3',
            blocks: [{ id: 'b1', kind: 'claim', depth: 0, text: 'Only tenant A sees this', origin: 'human', updatedAt: '2026-12-24T00:00:00Z' }],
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
            schema: 'thinker-markup/v3',
            blocks: [{ id: 'b1', kind: 'claim', depth: 0, text: 'x', origin: 'human', updatedAt: '2026-12-24T00:00:00Z' }],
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

        if (instructions.includes('empirical fact-retrieval planner')) {
          return makeResponsesSse({
            model: 'gpt-5.2',
            reasoning: 'Let me plan two concise queries...',
            text: JSON.stringify({ queries: ['ai autocomplete writing rigor study'] }),
            feeNanos: 500_000,
          });
        }
        if (instructions.includes('empirical fact verifier')) {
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
      schema: 'thinker-markup/v3',
      blocks: [
        {
          id: 'b_claim',
          kind: 'claim',
          depth: 0,
          text: 'Inline autocomplete degrades structural rigor in essays.',
          origin: 'human',
          updatedAt: '2026-12-24T00:00:00Z',
        },
        {
          id: 'b_edited',
          kind: 'claim',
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

        if (instructions.includes('联网事实检索规划器')) {
          return makeResponsesSse({
            model: 'deepseek-flash',
            reasoning: 'We need Chinese queries for Feishu and Notion...',
            text: JSON.stringify({ queries: ['飞书云文档 定位 协作', 'Notion 托管 协作'] }),
            feeNanos: 200_000,
          });
        }
        if (instructions.includes('联网事实核验器')) {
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
              schema: 'thinker-markup/v3',
              blocks: [
                {
                  id: 'b_zh',
                  kind: 'claim',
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
    expect(seenInstructions.some((s) => s.includes('联网事实核验器'))).toBe(true);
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
              schema: 'thinker-markup/v3',
              blocks: [
                {
                  id: 'b_1',
                  kind: 'claim',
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

  it('enforces mandatory expectedRevision and rejects oversized title/subtitle without silent truncation', async () => {
    const { db } = createMockD1();
    const env = { DB: db, ASSETS: {} as Fetcher } as Env;
    const app = createApp();
    const token = 'tk_strict_validation_workspace_1234567890';

    const badTitleRes = await app.fetch(
      new Request('https://thinker.test/api/documents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'x'.repeat(201),
          subtitle: '',
          markup: {
            schema: 'thinker-markup/v3',
            blocks: [{ id: 'b1', kind: 'question', depth: 0, text: 'Test?', origin: 'human', updatedAt: new Date().toISOString() }],
          },
        }),
      }),
      env,
    );
    expect(badTitleRes.status).toBe(400);

    const createdRes = await app.fetch(
      new Request('https://thinker.test/api/documents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Strict CAS',
          subtitle: 'Scope',
          markup: {
            schema: 'thinker-markup/v3',
            blocks: [{ id: 'b1', kind: 'question', depth: 0, text: 'Valid?', origin: 'human', updatedAt: new Date().toISOString() }],
          },
        }),
      }),
      env,
    );
    expect(createdRes.status).toBe(201);
    const { document: doc } = (await createdRes.json()) as { document: { id: string; revision: number } };

    // PUT without expectedRevision MUST fail 400
    const noRevRes = await app.fetch(
      new Request(`https://thinker.test/api/documents/${doc.id}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'No rev',
          subtitle: '',
          markup: {
            schema: 'thinker-markup/v3',
            blocks: [{ id: 'b1', kind: 'question', depth: 0, text: 'Updated', origin: 'human', updatedAt: new Date().toISOString() }],
          },
        }),
      }),
      env,
    );
    expect(noRevRes.status).toBe(400);

    // Oversized subtitle rejected with 400
    const badSubRes = await app.fetch(
      new Request(`https://thinker.test/api/documents/${doc.id}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Strict CAS',
          subtitle: 's'.repeat(501),
          expectedRevision: 1,
          markup: {
            schema: 'thinker-markup/v3',
            blocks: [{ id: 'b1', kind: 'question', depth: 0, text: 'Valid?', origin: 'human', updatedAt: new Date().toISOString() }],
          },
        }),
      }),
      env,
    );
    expect(badSubRes.status).toBe(400);
  });

  it('redacts Norm upstream secrets, rejects incomplete SSE, marks zero-source research offline, strips <think> inside JSON, and enforces unique branch IDs', async () => {
    const { db } = createMockD1();
    const env = { DB: db, ASSETS: {} as Fetcher } as Env;
    const token = 'tk_hardening_workspace_12345678901234567890';
    const secretKey = 'sk-norm-supersecret-leak-check-999999';

    // 1. Upstream error containing sk-norm key must NEVER echo key back
    const leakApp = createApp({
      fetcher: async () =>
        new Response(JSON.stringify({ error: { message: `Invalid key ${secretKey} on upstream` } }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }),
    });
    const leakRes = await leakApp.fetch(
      new Request('https://thinker.test/api/norm/models', {
        headers: { 'X-Norm-Api-Key': secretKey },
      }),
      env,
    );
    expect(leakRes.status).toBe(401);
    const leakBody = await leakRes.text();
    expect(leakBody).not.toContain(secretKey);

    // Create a document with subtitle for AI tests
    const docRes = await leakApp.fetch(
      new Request('https://thinker.test/api/documents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Rate Limit Proof',
          subtitle: 'Boundary: edge serverless workers only',
          markup: {
            schema: 'thinker-markup/v3',
            blocks: [
              {
                id: 'b_q',
                kind: 'question',
                depth: 0,
                text: 'Why do serverless rate limiters drift under burst traffic?',
                origin: 'human',
                updatedAt: new Date().toISOString(),
              },
            ],
          },
        }),
      }),
      env,
    );
    const { document: doc } = (await docRes.json()) as { document: { id: string } };

    // 2. Incomplete SSE stream without response.completed MUST fail 502
    const sseIncompleteApp = createApp({
      fetcher: async () => {
        const sse =
          'event: response.output_text.delta\n' +
          'data: {"type":"response.output_text.delta","delta":"{\"coreTension\":\"partial"}\n\n' +
          'event: response.incomplete\n' +
          'data: {"type":"response.incomplete","response":{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"}}}\n\n';
        return new Response(sse, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      },
    });
    const incRes = await sseIncompleteApp.fetch(
      new Request('https://thinker.test/api/ai/deduce', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Norm-Api-Key': secretKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          documentId: doc.id,
          blockId: 'b_q',
          model: 'gpt-5.2',
          lang: 'en',
        }),
      }),
      env,
    );
    expect(incRes.status).toBe(502);

    // 3. Deduction: duplicate branch IDs normalized to br_1/br_2, <think> stripped inside JSON, subtitle forwarded
    let capturedBody = '';
    const deduceApp = createApp({
      fetcher: async (_input, init) => {
        capturedBody = typeof init?.body === 'string' ? init.body : '';
        const payload = {
          coreTension: '<think>secret chain</think>Consistency vs latency',
          framingNote: 'Split by coordination layer',
          branches: [
            { id: 'dup', axis: 'State', title: 'Local memory', hypothesis: '<think>hmm</think>Per-isolate counters drift.', reasoningChain: ['Step 1'], assumptions: [], blindSpot: 'Reset on cold start', falsificationTest: 'Measure burst', candidateSnippet: 'Per-isolate counters drift under burst.' },
            { id: 'dup', axis: 'Network', title: 'Central store', hypothesis: 'Central locks add RTT.', reasoningChain: ['Step 2'], assumptions: [], blindSpot: 'Tail latency', falsificationTest: 'Measure p99', candidateSnippet: 'Central locks add RTT.' },
          ],
          missingVariables: [],
        };
        return makeResponsesSse({ model: 'gpt-5.2', text: JSON.stringify(payload), feeNanos: 1200 });
      },
    });
    const dedRes = await deduceApp.fetch(
      new Request('https://thinker.test/api/ai/deduce', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Norm-Api-Key': secretKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          documentId: doc.id,
          blockId: 'b_q',
          model: 'gpt-5.2',
          lang: 'en',
        }),
      }),
      env,
    );
    expect(dedRes.status).toBe(200);
    expect(capturedBody).toContain('Boundary: edge serverless workers only');
    const dedJson = (await dedRes.json()) as {
      entry: { blockTextHash: string; payload: { coreTension: string; branches: Array<{ id: string; hypothesis: string }> } };
    };
    expect(dedJson.entry.blockTextHash).toMatch(/^h_[0-9a-f]{8}_\d+$/);
    expect(dedJson.entry.payload.coreTension).toBe('Consistency vs latency');
    expect(dedJson.entry.payload.branches.map((b) => b.id)).toEqual(['br_1', 'br_2']);
    expect(dedJson.entry.payload.branches[0].hypothesis).not.toContain('<think>');

    // 4. Research with zero live sources MUST mark offlineAnalysis=true and strip fabricated cards & candidateSnippet
    const offlineResearchApp = createApp({
      fetcher: async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith('/v1/models')) {
          return new Response(JSON.stringify({ data: [{ id: 'gpt-5.2' }] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        const fakeOutput = {
          queries: ['serverless rate limiter drift'],
          verdictSummary: 'Offline falsification note: check burst benchmarks.',
          confidence: 'high',
          evidenceCards: [
            {
              verdict: 'supports',
              headline: 'Fabricated',
              dataPoint: '99%',
              analysis: 'Made up',
              adoptText: 'Made up',
              sourceTitle: 'Fake',
              sourceUrl: 'javascript:alert(1)',
            },
          ],
          blindSpots: ['No live benchmark yet'],
          followUpQuestions: ['What is p99?'],
          candidateSnippet: 'Should never be adoptable when offline',
        };
        return makeResponsesSse({ model: 'gpt-5.2', text: JSON.stringify(fakeOutput), feeNanos: 900 });
      },
    });
    const offRes = await offlineResearchApp.fetch(
      new Request('https://thinker.test/api/ai/research', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Norm-Api-Key': secretKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          documentId: doc.id,
          blockId: 'b_q',
          model: 'gpt-5.2',
          lang: 'en',
        }),
      }),
      env,
    );
    expect(offRes.status).toBe(200);
    const offJson = (await offRes.json()) as {
      entry: {
        payload: {
          offlineAnalysis?: boolean;
          confidence: string;
          evidenceCards: unknown[];
          candidateSnippet: string;
        };
      };
    };
    expect(offJson.entry.payload.offlineAnalysis).toBe(true);
    expect(offJson.entry.payload.confidence).toBe('low');
    expect(offJson.entry.payload.evidenceCards).toEqual([]);
    expect(offJson.entry.payload.candidateSnippet).toBe('');
  });


  it('supports bottom-up multi-fact induction via POST /api/ai/induce and rejects <2 facts', async () => {
    const { db } = createSqliteD1();
    const env = { DB: db } as unknown as Env;
    const token = 'ws_induce_token_0123456789abcdef';
    const secretKey = 'sk-norm-induce-secret-9999';

    const createAppBase = createApp();
    const createRes = await createAppBase.fetch(
      new Request('https://thinker.test/api/documents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Pricing Induction',
          subtitle: 'Scope: SMB SaaS',
          markup: {
            schema: 'thinker-markup/v3',
            blocks: [
              { id: 'f1', kind: 'fact', depth: 0, text: 'Team A cut seat price 30% and net retention rose 12%.', origin: 'human', updatedAt: '' },
              { id: 'f2', kind: 'fact', depth: 0, text: 'Team B raised seat price 25% and self-serve churn doubled.', origin: 'human', updatedAt: '' },
            ],
          },
        }),
      }),
      env,
    );
    expect(createRes.status).toBe(201);
    const { document: doc } = (await createRes.json()) as { document: { id: string } };

    // Reject < 2 facts with 400
    const badRes = await createAppBase.fetch(
      new Request('https://thinker.test/api/ai/induce', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Norm-Api-Key': secretKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          documentId: doc.id,
          blockIds: ['f1'],
          model: 'gpt-5.2',
          lang: 'en',
        }),
      }),
      env,
    );
    expect(badRes.status).toBe(400);

    // Succeed with 2 facts, enforce deterministic branch IDs, strip <think>, and tag mode=induction
    const induceApp = createApp({
      fetcher: async () =>
        makeResponsesSse({
          model: 'gpt-5.2',
          text: JSON.stringify({
            coreTension: '<think>internal</think>Seat pricing elasticity drives SMB retention.',
            framingNote: 'Two-case sample; check enterprise control.',
            branches: [
              {
                id: 'same',
                axis: 'Price Elasticity',
                title: 'Self-serve sensitivity',
                hypothesis: '<think>hmm</think>SMB self-serve retention responds strongly to seat price.',
                reasoningChain: ['[Fact 1] price cut lifted retention', '[Fact 2] price hike doubled churn'],
                assumptions: ['Comparable product quality'],
                blindSpot: 'Only two teams sampled',
                falsificationTest: 'Check an SMB tool that raised price without churn spike',
                candidateSnippet: 'SMB self-serve retention is highly elastic to per-seat price changes.',
              },
              {
                id: 'same',
                axis: 'Threshold Effect',
                title: 'Budget approval cliff',
                hypothesis: 'Crossing monthly card limit triggers finance review.',
                reasoningChain: ['[Fact 2] 25% hike pushed teams over approval cap'],
                assumptions: ['Fixed manager discretionary cap'],
                blindSpot: 'Contract sizes not reported',
                falsificationTest: 'Compare churn above vs below discretionary cap',
                candidateSnippet: 'Churn spikes when seat hikes cross manager card approval limits.',
              },
            ],
            missingVariables: ['What happened to gross margin in Team A?'],
          }),
          feeNanos: 1800,
        }),
    });

    const okRes = await induceApp.fetch(
      new Request('https://thinker.test/api/ai/induce', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Norm-Api-Key': secretKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          documentId: doc.id,
          blockIds: ['f2', 'f1'],
          model: 'gpt-5.2',
          userPrompt: 'Focus on pricing mechanism',
          lang: 'en',
        }),
      }),
      env,
    );
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as {
      entry: {
        kind: string;
        blockId: string;
        payload: {
          mode: string;
          sourceFactIds: string[];
          sourceFactPreviews: string[];
          coreTension: string;
          branches: Array<{ id: string; hypothesis: string }>;
        };
      };
    };
    expect(okJson.entry.kind).toBe('deduction');
    expect(okJson.entry.blockId).toBe('f1');
    expect(okJson.entry.payload.mode).toBe('induction');
    expect(okJson.entry.payload.sourceFactIds).toEqual(['f1', 'f2']);
    expect(okJson.entry.payload.sourceFactPreviews).toHaveLength(2);
    expect(okJson.entry.payload.coreTension).not.toContain('<think>');
    expect(okJson.entry.payload.branches.map((b) => b.id)).toEqual(['br_1', 'br_2']);
    expect(okJson.entry.payload.branches[0].hypothesis).not.toContain('<think>');
  });
});

describe('Norm Responses max_output_tokens adaptation', () => {
  it('parses lower max_output_tokens caps from upstream 400 error messages', async () => {
    const { resolveLowerMaxTokensFromError } = await import('../src/norm');
    expect(resolveLowerMaxTokensFromError('max_tokens: 16384 > 8192', 16384)).toBe(8192);
    expect(
      resolveLowerMaxTokensFromError('max_output_tokens must be <= 4096 for this model', 16384),
    ).toBe(4096);
    expect(
      resolveLowerMaxTokensFromError('Invalid max_tokens: valid range [1, 8192]', 16384),
    ).toBe(8192);
    expect(
      resolveLowerMaxTokensFromError('max_tokens exceeds model limit', 16384),
    ).toBe(8192);
    expect(
      resolveLowerMaxTokensFromError('unrelated validation error', 16384),
    ).toBeNull();
  });

  it('auto-escalates max_output_tokens once on response.incomplete(max_output_tokens) and accumulates cost', async () => {
    const { normRespond } = await import('../src/norm');
    const seenMax: number[] = [];
    let attempt = 0;

    const res = await normRespond(
      'https://norm.test',
      'sk-norm-test-key',
      {
        model: 'gpt-5.2',
        messages: [
          { role: 'system', content: 'Return JSON.' },
          { role: 'user', content: 'Analyze.' },
        ],
        maxTokens: 16384,
        jsonMode: true,
      },
      async (_url, init) => {
        attempt += 1;
        const body = JSON.parse(String(init?.body ?? '{}')) as { max_output_tokens?: number };
        seenMax.push(body.max_output_tokens ?? -1);
        if (attempt === 1) {
          const sse =
            'event: response.reasoning_text.delta\n' +
            'data: {"type":"response.reasoning_text.delta","delta":"thinking..."}\n\n' +
            'event: response.incomplete\n' +
            'data: {"type":"response.incomplete","response":{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"cost_usd_nanos":1200}}\n\n';
          return new Response(sse, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          });
        }
        const sse =
          'event: response.output_text.delta\n' +
          'data: {"type":"response.output_text.delta","delta":"{\\"ok\\":true}"}\n\n' +
          'event: response.completed\n' +
          'data: {"type":"response.completed","response":{"status":"completed","model":"gpt-5.2","cost_usd_nanos":2500,"output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"{\\"ok\\":true}"}]}]}}\n\n';
        return new Response(sse, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      },
    );

    expect(seenMax).toEqual([16384, 32768]);
    expect(res.content).toBe('{"ok":true}');
    expect(res.costNanos).toBe(3700);
  });

  it('auto-steps down max_output_tokens once when upstream rejects 16384 with HTTP 400 ceiling error', async () => {
    const { normRespond } = await import('../src/norm');
    const seenMax: number[] = [];
    let attempt = 0;

    const res = await normRespond(
      'https://norm.test',
      'sk-norm-test-key',
      {
        model: 'deepseek-chat',
        messages: [{ role: 'user', content: 'Hello' }],
        maxTokens: 16384,
      },
      async (_url, init) => {
        attempt += 1;
        const body = JSON.parse(String(init?.body ?? '{}')) as { max_output_tokens?: number };
        seenMax.push(body.max_output_tokens ?? -1);
        if (attempt === 1) {
          return new Response(
            JSON.stringify({
              error: { message: 'Invalid max_tokens: 16384 > 8192 maximum allowed' },
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } },
          );
        }
        const sse =
          'event: response.completed\n' +
          'data: {"type":"response.completed","response":{"status":"completed","model":"deepseek-chat","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"done"}]}]}}\n\n';
        return new Response(sse, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      },
    );

    expect(seenMax).toEqual([16384, 8192]);
    expect(res.content).toBe('done');
  });
});
