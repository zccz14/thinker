import { Hono } from 'hono';
import { requireNormApiKey, requireWorkspaceHash } from '../auth';
import { DEFAULT_NORM_BASE_URL, MAX_JSON_BODY_BYTES, type Env } from '../env';
import { fail, HttpError, readJsonBody } from '../http';
import { computeDocumentStats, parseMarkup, type ThinkerBlock } from '../markup';
import {
  listNormModels,
  normChatComplete,
  normWebSearch,
  type NormSearchSource,
  type SearchModel,
} from '../norm';
import {
  buildDeductionMessages,
  buildDialogueMessages,
  buildResearchSynthesisMessages,
  buildSearchPlanMessages,
  buildStructureAuditMessages,
  extractJsonFromModelOutput,
  verifyEvidenceCards,
  type DeductionPayload,
  type ResearchPayload,
  type StructureAuditPayload,
} from '../prompts';
import { getDocument, listStyleSamples, saveWorkbenchEntry } from '../store';

export interface AiRouteOptions {
  fetcher?: typeof fetch;
}

function normBase(env: Env): string {
  return env.NORM_BASE_URL?.trim() || DEFAULT_NORM_BASE_URL;
}

function readLang(raw: unknown): 'zh' | 'en' {
  return raw === 'en' ? 'en' : 'zh';
}

function findBlockOrThrow(blocks: ThinkerBlock[], blockId: string): ThinkerBlock {
  const found = blocks.find((b) => b.id === blockId);
  if (!found) fail(404, 'block_not_found', `Block ${blockId} was not found in document`);
  if (!found.text.trim()) {
    fail(400, 'block_empty', 'Write at least a short claim or question in this block first');
  }
  return found;
}

export function createAiRoutes(options: AiRouteOptions = {}) {
  const fetcher = options.fetcher ?? fetch;
  const ai = new Hono<{ Bindings: Env }>();

  ai.get('/norm/models', async (c) => {
    const apiKey = requireNormApiKey(c.req.raw);
    const result = await listNormModels(normBase(c.env), apiKey, fetcher);
    return c.json({ normBaseUrl: normBase(c.env), ...result });
  });

  ai.post('/ai/research', async (c) => {
    const workspaceHash = await requireWorkspaceHash(c.req.raw);
    const apiKey = requireNormApiKey(c.req.raw);
    const body = await readJsonBody<{
      documentId?: unknown;
      blockId?: unknown;
      model?: unknown;
      searchModel?: unknown;
      userFocus?: unknown;
      lang?: unknown;
      title?: unknown;
      markup?: unknown;
    }>(c.req.raw, MAX_JSON_BODY_BYTES);

    const documentId = typeof body.documentId === 'string' ? body.documentId.trim() : '';
    const blockId = typeof body.blockId === 'string' ? body.blockId.trim() : '';
    const model = typeof body.model === 'string' ? body.model.trim() : '';
    const lang = readLang(body.lang);
    const userFocus = typeof body.userFocus === 'string' ? body.userFocus.trim().slice(0, 1000) : '';

    if (!documentId || !blockId) fail(400, 'target_required', 'documentId and blockId are required');
    if (!model) fail(400, 'model_required', 'Select a Norm chat model in Settings first');

    const storedDoc = await getDocument(c.env.DB, workspaceHash, documentId);
    if (!storedDoc) fail(404, 'document_not_found', 'Document not found');

    const markup = body.markup ? parseMarkup(body.markup) : storedDoc.markup;
    const title = typeof body.title === 'string' ? body.title : storedDoc.title;
    const block = findBlockOrThrow(markup.blocks, blockId);
    const styleSamples = await listStyleSamples(c.env.DB, workspaceHash, 6);

    const base = normBase(c.env);
    let totalCostNanos = 0;

    const planMessages = buildSearchPlanMessages(title, block, markup, userFocus, lang);
    const planRes = await normChatComplete(
      base,
      apiKey,
      {
        model,
        messages: planMessages,
        temperature: 0.2,
        maxTokens: 320,
        jsonMode: true,
        sessionId: `${documentId}:${blockId}`,
      },
      fetcher,
    );
    totalCostNanos += planRes.costNanos;

    let queries: string[] = [];
    try {
      const parsed = extractJsonFromModelOutput(planRes.content);
      if (Array.isArray(parsed.queries)) {
        queries = parsed.queries
          .filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
          .map((q) => q.trim().slice(0, 110))
          .slice(0, 3);
      }
    } catch {
      queries = [];
    }
    if (queries.length === 0) queries = [block.text.trim().slice(0, 100)];

    const requestedSearchModel: SearchModel | null =
      body.searchModel === 'deepseek-search' || body.searchModel === 'openai-search'
        ? body.searchModel
        : null;

    let activeSearchModel: SearchModel | null = requestedSearchModel;
    if (!activeSearchModel) {
      try {
        const catalog = await listNormModels(base, apiKey, fetcher);
        activeSearchModel = catalog.searchModels[0] ?? null;
      } catch {
        activeSearchModel = null;
      }
    }

    const collectedSources: NormSearchSource[] = [];
    const seenUrls = new Set<string>();
    let searchWarning: string | undefined;

    if (activeSearchModel) {
      const settled = await Promise.allSettled(
        queries.map((q) => normWebSearch(base, apiKey, activeSearchModel, q, fetcher)),
      );
      const errors: string[] = [];
      for (const item of settled) {
        if (item.status === 'fulfilled') {
          totalCostNanos += item.value.costNanos;
          for (const src of item.value.sources) {
            if (!seenUrls.has(src.url)) {
              seenUrls.add(src.url);
              collectedSources.push(src);
            }
          }
        } else {
          const msg =
            item.reason instanceof HttpError
              ? item.reason.message
              : item.reason instanceof Error
                ? item.reason.message
                : 'Search failed';
          errors.push(msg);
        }
      }
      if (collectedSources.length === 0 && errors.length > 0) searchWarning = errors[0];
    } else {
      searchWarning =
        lang === 'zh'
          ? '你的 Norm 密钥当前未开通 deepseek-search 或 openai-search 上游，本次仅提供未联网的证伪分析与检索建议；可在 norm.ntnl.io 启用搜索上游后重新求证。'
          : 'No deepseek-search or openai-search upstream is enabled on your Norm key yet; showing offline falsification analysis only. Enable a search model on norm.ntnl.io for live citations.';
    }

    const synthMessages = buildResearchSynthesisMessages({
      title,
      block,
      markup,
      userFocus,
      sources: collectedSources,
      styleSamples,
      lang,
    });
    const synthRes = await normChatComplete(
      base,
      apiKey,
      {
        model,
        messages: synthMessages,
        temperature: 0.25,
        maxTokens: 1600,
        jsonMode: true,
        sessionId: `${documentId}:${blockId}`,
      },
      fetcher,
    );
    totalCostNanos += synthRes.costNanos;

    let parsedSynth: Record<string, unknown> = {};
    try {
      parsedSynth = extractJsonFromModelOutput(synthRes.content);
    } catch {
      parsedSynth = { verdictSummary: synthRes.content };
    }

    const evidenceCards = verifyEvidenceCards(parsedSynth.evidenceCards, collectedSources);
    const confidence =
      parsedSynth.confidence === 'high' ||
      parsedSynth.confidence === 'medium' ||
      parsedSynth.confidence === 'low'
        ? parsedSynth.confidence
        : collectedSources.length > 0
          ? 'medium'
          : 'low';

    const payload: ResearchPayload = {
      queries,
      searchModelUsed: activeSearchModel,
      ...(searchWarning ? { searchWarning } : {}),
      verdictSummary:
        typeof parsedSynth.verdictSummary === 'string'
          ? parsedSynth.verdictSummary.trim()
          : synthRes.content.trim(),
      confidence,
      evidenceCards,
      blindSpots: Array.isArray(parsedSynth.blindSpots)
        ? parsedSynth.blindSpots.filter((s): s is string => typeof s === 'string').slice(0, 6)
        : [],
      followUpQuestions: Array.isArray(parsedSynth.followUpQuestions)
        ? parsedSynth.followUpQuestions.filter((s): s is string => typeof s === 'string').slice(0, 5)
        : [],
      candidateSnippet:
        typeof parsedSynth.candidateSnippet === 'string' ? parsedSynth.candidateSnippet.trim() : '',
      rawSourcesCount: collectedSources.length,
    };

    const entry = await saveWorkbenchEntry(c.env.DB, workspaceHash, {
      documentId,
      blockId,
      kind: 'research',
      prompt: userFocus || block.text.slice(0, 280),
      payload,
      model: synthRes.model,
      costNanos: totalCostNanos,
    });

    return c.json({ entry });
  });

  ai.post('/ai/deduce', async (c) => {
    const workspaceHash = await requireWorkspaceHash(c.req.raw);
    const apiKey = requireNormApiKey(c.req.raw);
    const body = await readJsonBody<{
      documentId?: unknown;
      blockId?: unknown;
      model?: unknown;
      userPrompt?: unknown;
      lang?: unknown;
      title?: unknown;
      markup?: unknown;
    }>(c.req.raw, MAX_JSON_BODY_BYTES);

    const documentId = typeof body.documentId === 'string' ? body.documentId.trim() : '';
    const blockId = typeof body.blockId === 'string' ? body.blockId.trim() : '';
    const model = typeof body.model === 'string' ? body.model.trim() : '';
    const lang = readLang(body.lang);
    const userPrompt =
      typeof body.userPrompt === 'string' ? body.userPrompt.trim().slice(0, 1200) : '';

    if (!documentId || !blockId) fail(400, 'target_required', 'documentId and blockId are required');
    if (!model) fail(400, 'model_required', 'Select a Norm chat model in Settings first');

    const storedDoc = await getDocument(c.env.DB, workspaceHash, documentId);
    if (!storedDoc) fail(404, 'document_not_found', 'Document not found');

    const markup = body.markup ? parseMarkup(body.markup) : storedDoc.markup;
    const title = typeof body.title === 'string' ? body.title : storedDoc.title;
    const block = findBlockOrThrow(markup.blocks, blockId);
    const styleSamples = await listStyleSamples(c.env.DB, workspaceHash, 6);

    const messages = buildDeductionMessages({
      title,
      block,
      markup,
      userPrompt,
      styleSamples,
      lang,
    });

    const res = await normChatComplete(
      normBase(c.env),
      apiKey,
      {
        model,
        messages,
        temperature: 0.45,
        maxTokens: 2000,
        jsonMode: true,
        sessionId: `${documentId}:${blockId}`,
      },
      fetcher,
    );

    let parsed: Record<string, unknown> = {};
    try {
      parsed = extractJsonFromModelOutput(res.content);
    } catch {
      parsed = { coreTension: res.content, branches: [] };
    }

    const rawBranches = Array.isArray(parsed.branches) ? parsed.branches : [];
    const branches = rawBranches
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .slice(0, 5)
      .map((b, idx) => ({
        id: typeof b.id === 'string' && b.id.trim() ? b.id.trim() : `br_${idx + 1}`,
        title: typeof b.title === 'string' ? b.title.trim() : `Branch ${idx + 1}`,
        hypothesis: typeof b.hypothesis === 'string' ? b.hypothesis.trim() : '',
        reasoningChain: Array.isArray(b.reasoningChain)
          ? b.reasoningChain.filter((s): s is string => typeof s === 'string')
          : [],
        assumptions: Array.isArray(b.assumptions)
          ? b.assumptions.filter((s): s is string => typeof s === 'string')
          : [],
        blindSpot: typeof b.blindSpot === 'string' ? b.blindSpot.trim() : '',
        falsificationTest: typeof b.falsificationTest === 'string' ? b.falsificationTest.trim() : '',
        candidateSnippet: typeof b.candidateSnippet === 'string' ? b.candidateSnippet.trim() : '',
      }));

    const payload: DeductionPayload = {
      coreTension: typeof parsed.coreTension === 'string' ? parsed.coreTension.trim() : '',
      framingNote: typeof parsed.framingNote === 'string' ? parsed.framingNote.trim() : '',
      branches,
      missingVariables: Array.isArray(parsed.missingVariables)
        ? parsed.missingVariables.filter((s): s is string => typeof s === 'string').slice(0, 6)
        : [],
    };

    const entry = await saveWorkbenchEntry(c.env.DB, workspaceHash, {
      documentId,
      blockId,
      kind: 'deduction',
      prompt: userPrompt || block.text.slice(0, 280),
      payload,
      model: res.model,
      costNanos: res.costNanos,
    });

    return c.json({ entry });
  });

  ai.post('/ai/dialogue', async (c) => {
    const workspaceHash = await requireWorkspaceHash(c.req.raw);
    const apiKey = requireNormApiKey(c.req.raw);
    const body = await readJsonBody<{
      documentId?: unknown;
      blockId?: unknown;
      model?: unknown;
      message?: unknown;
      history?: unknown;
      lang?: unknown;
      title?: unknown;
      markup?: unknown;
    }>(c.req.raw, MAX_JSON_BODY_BYTES);

    const documentId = typeof body.documentId === 'string' ? body.documentId.trim() : '';
    const blockId = typeof body.blockId === 'string' ? body.blockId.trim() : '';
    const model = typeof body.model === 'string' ? body.model.trim() : '';
    const message = typeof body.message === 'string' ? body.message.trim().slice(0, 2000) : '';
    const lang = readLang(body.lang);

    if (!documentId || !blockId) fail(400, 'target_required', 'documentId and blockId are required');
    if (!model) fail(400, 'model_required', 'Select a Norm chat model in Settings first');
    if (!message) fail(400, 'message_required', 'Enter a question or thought to discuss');

    const storedDoc = await getDocument(c.env.DB, workspaceHash, documentId);
    if (!storedDoc) fail(404, 'document_not_found', 'Document not found');

    const markup = body.markup ? parseMarkup(body.markup) : storedDoc.markup;
    const title = typeof body.title === 'string' ? body.title : storedDoc.title;
    const block = findBlockOrThrow(markup.blocks, blockId);
    const styleSamples = await listStyleSamples(c.env.DB, workspaceHash, 6);

    const history: Array<{ role: 'user' | 'assistant'; content: string }> = Array.isArray(
      body.history,
    )
      ? body.history
          .filter(
            (h): h is { role: 'user' | 'assistant'; content: string } =>
              Boolean(
                h &&
                  typeof h === 'object' &&
                  ((h as Record<string, unknown>).role === 'user' ||
                    (h as Record<string, unknown>).role === 'assistant') &&
                  typeof (h as Record<string, unknown>).content === 'string',
              ),
          )
          .slice(-10)
      : [];

    const messages = buildDialogueMessages({
      title,
      block,
      markup,
      history,
      userMessage: message,
      styleSamples,
      lang,
    });

    const res = await normChatComplete(
      normBase(c.env),
      apiKey,
      {
        model,
        messages,
        temperature: 0.4,
        maxTokens: 1200,
        jsonMode: true,
        sessionId: `${documentId}:${blockId}`,
      },
      fetcher,
    );

    let parsed: Record<string, unknown> = {};
    try {
      parsed = extractJsonFromModelOutput(res.content);
    } catch {
      parsed = { reply: res.content };
    }

    const payload = {
      userMessage: message,
      reply: typeof parsed.reply === 'string' ? parsed.reply.trim() : res.content.trim(),
      candidateSnippet:
        typeof parsed.candidateSnippet === 'string' && parsed.candidateSnippet.trim()
          ? parsed.candidateSnippet.trim()
          : null,
      sharpQuestion: typeof parsed.sharpQuestion === 'string' ? parsed.sharpQuestion.trim() : '',
    };

    const entry = await saveWorkbenchEntry(c.env.DB, workspaceHash, {
      documentId,
      blockId,
      kind: 'dialogue',
      prompt: message,
      payload,
      model: res.model,
      costNanos: res.costNanos,
    });

    return c.json({ entry });
  });

  ai.post('/ai/audit', async (c) => {
    const workspaceHash = await requireWorkspaceHash(c.req.raw);
    const apiKey = requireNormApiKey(c.req.raw);
    const body = await readJsonBody<{
      documentId?: unknown;
      model?: unknown;
      lang?: unknown;
      title?: unknown;
      markup?: unknown;
    }>(c.req.raw, MAX_JSON_BODY_BYTES);

    const documentId = typeof body.documentId === 'string' ? body.documentId.trim() : '';
    const model = typeof body.model === 'string' ? body.model.trim() : '';
    const lang = readLang(body.lang);

    if (!documentId) fail(400, 'document_required', 'documentId is required');
    if (!model) fail(400, 'model_required', 'Select a Norm chat model in Settings first');

    const storedDoc = await getDocument(c.env.DB, workspaceHash, documentId);
    if (!storedDoc) fail(404, 'document_not_found', 'Document not found');

    const markup = body.markup ? parseMarkup(body.markup) : storedDoc.markup;
    const title = typeof body.title === 'string' ? body.title : storedDoc.title;
    const stats = computeDocumentStats(markup);
    if (stats.totalChars < 20) {
      fail(400, 'document_too_short', 'Write a few sentences before running a structure audit');
    }

    const messages = buildStructureAuditMessages({ title, markup, stats, lang });
    const res = await normChatComplete(
      normBase(c.env),
      apiKey,
      {
        model,
        messages,
        temperature: 0.25,
        maxTokens: 1600,
        jsonMode: true,
        sessionId: `${documentId}:audit`,
      },
      fetcher,
    );

    let parsed: Record<string, unknown> = {};
    try {
      parsed = extractJsonFromModelOutput(res.content);
    } catch {
      parsed = { overallSummary: res.content };
    }

    const parseIssues = (raw: unknown): StructureAuditPayload["argumentSplits"] =>
      Array.isArray(raw)
        ? raw
            .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
            .slice(0, 8)
            .map((i) => ({
              blockId: typeof i.blockId === 'string' ? i.blockId.trim() : '',
              section: typeof i.section === 'string' ? i.section.trim() : '',
              severity:
                (i.severity === 'high' || i.severity === 'medium' || i.severity === 'low' ? i.severity : 'medium') as 'high' | 'medium' | 'low',
              issue: typeof i.issue === 'string' ? i.issue.trim() : '',
              suggestion: typeof i.suggestion === 'string' ? i.suggestion.trim() : '',
            }))
        : [];

    const payload: StructureAuditPayload = {
      overallSummary:
        typeof parsed.overallSummary === 'string'
          ? parsed.overallSummary.trim()
          : res.content.trim(),
      thesisClarity:
        parsed.thesisClarity === 'sharp' ||
        parsed.thesisClarity === 'mixed' ||
        parsed.thesisClarity === 'diffuse'
          ? parsed.thesisClarity
          : 'mixed',
      argumentSplits: parseIssues(parsed.argumentSplits),
      balanceIssues: parseIssues(parsed.balanceIssues),
      unsupportedClaims: parseIssues(parsed.unsupportedClaims),
      nextActions: Array.isArray(parsed.nextActions)
        ? parsed.nextActions.filter((s): s is string => typeof s === 'string').slice(0, 6)
        : [],
    };

    const entry = await saveWorkbenchEntry(c.env.DB, workspaceHash, {
      documentId,
      blockId: '__document__',
      kind: 'audit',
      prompt: 'Full-document structure audit',
      payload,
      model: res.model,
      costNanos: res.costNanos,
    });

    return c.json({ entry, stats });
  });

  return ai;
}
