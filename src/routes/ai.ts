import { Hono } from 'hono';
import { requireNormApiKey, requireWorkspaceHash } from '../auth';
import { DEFAULT_NORM_BASE_URL, MAX_JSON_BODY_BYTES, type Env } from '../env';
import { fail, hashBlockText, HttpError, readJsonBody, redactSecrets } from '../http';
import {
  computeDocumentStats,
  MAX_SUBTITLE_CHARS,
  MAX_TITLE_CHARS,
  parseMarkup,
  type ThinkerBlock,
} from '../markup';
import {
  listNormModels,
  normRespond,
  normWebSearch,
  type NormSearchSource,
  type SearchModel,
} from '../norm';
import {
  buildDeductionMessages,
  buildDialogueMessages,
  buildInductionMessages,
  buildJsonRepairMessages,
  buildResearchSynthesisMessages,
  buildSearchPlanMessages,
  buildStructureAuditMessages,
  detectContentLanguage,
  extractJsonFromModelOutput,
  sanitizeModelText,
  verifyEvidenceCards,
  type ContentLanguage,
  type DeductionBranch,
  type DeductionPayload,
  type DialoguePayload,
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

function readLang(raw: unknown): ContentLanguage {
  return raw === 'en' ? 'en' : 'zh';
}

function readOptionalTitle(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (trimmed.length > MAX_TITLE_CHARS) {
    fail(400, 'title_too_long', `Title exceeds ${MAX_TITLE_CHARS} characters`);
  }
  return trimmed;
}

function readOptionalSubtitle(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (trimmed.length > MAX_SUBTITLE_CHARS) {
    fail(400, 'subtitle_too_long', `Subtitle exceeds ${MAX_SUBTITLE_CHARS} characters`);
  }
  return trimmed;
}

function findBlockOrThrow(blocks: ThinkerBlock[], blockId: string): ThinkerBlock {
  const found = blocks.find((b) => b.id === blockId);
  if (!found) fail(404, 'block_not_found', `Block ${blockId} was not found in document`);
  if (!found.text.trim()) {
    fail(400, 'block_empty', 'Write at least a short fact, claim, or question in this node first');
  }
  return found;
}

function cleanStringList(raw: unknown, maxItems: number, maxItemChars: number): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (out.length >= maxItems) break;
    const cleaned = sanitizeModelText(item, maxItemChars);
    if (cleaned) out.push(cleaned);
  }
  return out;
}

function normalizeCandidateBranches(
  rawBranches: unknown,
  lang: ContentLanguage,
): DeductionBranch[] {
  if (!Array.isArray(rawBranches)) return [];
  return rawBranches
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((b) => {
      const hypothesis = sanitizeModelText(b.hypothesis, 220);
      const candidateSnippet = sanitizeModelText(b.candidateSnippet, 280) || hypothesis;
      return { raw: b, hypothesis, candidateSnippet };
    })
    .filter((item) => item.hypothesis.length > 0 || item.candidateSnippet.length > 0)
    .slice(0, 5)
    .map(({ raw: b, hypothesis, candidateSnippet }, idx) => ({
      // Server always enforces deterministic unique branch IDs to prevent duplicate React keys/selection collisions
      id: `br_${idx + 1}`,
      axis:
        sanitizeModelText(b.axis, 40) ||
        (lang === 'zh'
          ? `维度 ${String.fromCharCode(65 + idx)}`
          : `Axis ${String.fromCharCode(65 + idx)}`),
      title: sanitizeModelText(b.title, 80) || `Claim ${idx + 1}`,
      hypothesis: hypothesis || candidateSnippet,
      reasoningChain: cleanStringList(b.reasoningChain, 4, 140),
      assumptions: cleanStringList(b.assumptions, 3, 120),
      blindSpot: sanitizeModelText(b.blindSpot, 180),
      falsificationTest: sanitizeModelText(b.falsificationTest, 180),
      candidateSnippet,
    }));
}

async function parseStructuredOrRepair(options: {
  base: string;
  apiKey: string;
  model: string;
  rawContent: string;
  schemaHint: string;
  lang: ContentLanguage;
  sessionId: string;
  fetcher: typeof fetch;
  validate: (parsed: Record<string, unknown>) => boolean;
}): Promise<{
  parsed: Record<string, unknown>;
  extraCostNanos: number;
}> {
  try {
    const parsed = extractJsonFromModelOutput(options.rawContent);
    if (options.validate(parsed)) {
      return { parsed, extraCostNanos: 0 };
    }
  } catch {
    // fall through to single strict repair attempt
  }

  let extraCostNanos = 0;
  try {
    const repairRes = await normRespond(
      options.base,
      options.apiKey,
      {
        model: options.model,
        messages: buildJsonRepairMessages(options.rawContent, options.schemaHint, options.lang),
        temperature: 0.1,
        maxTokens: 8192,
        jsonMode: true,
        sessionId: `${options.sessionId}:repair`,
      },
      options.fetcher,
    );
    extraCostNanos += repairRes.costNanos;
    const repaired = extractJsonFromModelOutput(repairRes.content);
    if (options.validate(repaired)) {
      return { parsed: repaired, extraCostNanos };
    }
  } catch {
    // fail closed below without persisting invalid or CoT output
  }

  fail(
    502,
    'model_invalid_structured_output',
    options.lang === 'zh'
      ? '模型输出了未完成、空字段或非结构化的推理过程，未写入侧栏。请重试或切换更稳定的模型。'
      : 'Model returned incomplete, empty, or unstructured output instead of a valid result. Please retry or switch models.',
  );
}

const BRANCH_SCHEMA_HINT =
  '{"coreTension": string, "framingNote": string, "branches": [{"id": string, "axis": string, "title": string, "hypothesis": string, "reasoningChain": string[], "assumptions": string[], "blindSpot": string, "falsificationTest": string, "candidateSnippet": string}], "missingVariables": string[]}';

function hasUsableBranch(p: Record<string, unknown>): boolean {
  return (
    Array.isArray(p.branches) &&
    p.branches.some(
      (item) =>
        Boolean(item && typeof item === 'object') &&
        (sanitizeModelText((item as Record<string, unknown>).hypothesis, 220).length > 0 ||
          sanitizeModelText((item as Record<string, unknown>).candidateSnippet, 280).length > 0),
    )
  );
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
      subtitle?: unknown;
      markup?: unknown;
    }>(c.req.raw, MAX_JSON_BODY_BYTES);

    const documentId = typeof body.documentId === 'string' ? body.documentId.trim() : '';
    const blockId = typeof body.blockId === 'string' ? body.blockId.trim() : '';
    const model = typeof body.model === 'string' ? body.model.trim() : '';
    const uiLang = readLang(body.lang);
    const userFocus = typeof body.userFocus === 'string' ? body.userFocus.trim().slice(0, 1000) : '';

    if (!documentId || !blockId) fail(400, 'target_required', 'documentId and blockId are required');
    if (!model) fail(400, 'model_required', 'Select a Norm chat model in Settings first');

    const storedDoc = await getDocument(c.env.DB, workspaceHash, documentId);
    if (!storedDoc) fail(404, 'document_not_found', 'Document not found');

    const markup = body.markup ? parseMarkup(body.markup) : storedDoc.markup;
    const title = readOptionalTitle(body.title, storedDoc.title);
    const subtitle = readOptionalSubtitle(body.subtitle, storedDoc.subtitle);
    const block = findBlockOrThrow(markup.blocks, blockId);
    const blockTextHash = hashBlockText(block.text);
    const lang = detectContentLanguage({
      targetText: block.text,
      userInput: userFocus,
      title,
      subtitle,
      blocks: markup.blocks,
      fallback: uiLang,
    });
    const styleSamples = await listStyleSamples(c.env.DB, workspaceHash, 6);

    const base = normBase(c.env);
    let totalCostNanos = 0;

    let queries: string[] = [];
    try {
      const planMessages = buildSearchPlanMessages(title, block, markup, userFocus, lang, subtitle);
      const planRes = await normRespond(
        base,
        apiKey,
        {
          model,
          messages: planMessages,
          temperature: 0.2,
          maxTokens: 8192,
          jsonMode: true,
          sessionId: `${documentId}:${blockId}`,
        },
        fetcher,
      );
      totalCostNanos += planRes.costNanos;
      const parsed = extractJsonFromModelOutput(planRes.content);
      if (Array.isArray(parsed.queries)) {
        queries = parsed.queries
          .map((q) => sanitizeModelText(q, 110))
          .filter((q) => q.length > 0)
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
              ? redactSecrets(item.reason.message)
              : 'Live web search failed';
          errors.push(msg);
        }
      }
      if (collectedSources.length === 0 && errors.length > 0) {
        searchWarning = errors[0];
      } else if (collectedSources.length === 0) {
        searchWarning =
          lang === 'zh'
            ? '联网检索未返回任何可验证来源；下方仅为离线证伪分析，不可直接作为事实采纳。'
            : 'Live search returned no verifiable sources; showing offline falsification analysis only (not adoptable as empirical facts).';
      }
    } else {
      searchWarning =
        lang === 'zh'
          ? '你的 Norm 密钥当前未开通 deepseek-search 或 openai-search 上游，本次仅提供未联网的证伪分析与检索建议；可在 norm.ntnl.io 启用搜索上游后重新查证。'
          : 'No deepseek-search or openai-search upstream is enabled on your Norm key yet; showing offline falsification analysis only. Enable a search model on norm.ntnl.io for live citations.';
    }

    const synthMessages = buildResearchSynthesisMessages({
      title,
      subtitle,
      block,
      markup,
      userFocus,
      sources: collectedSources,
      styleSamples,
      lang,
    });
    const synthRes = await normRespond(
      base,
      apiKey,
      {
        model,
        messages: synthMessages,
        temperature: 0.25,
        maxTokens: 16384,
        jsonMode: true,
        sessionId: `${documentId}:${blockId}`,
      },
      fetcher,
    );
    totalCostNanos += synthRes.costNanos;

    const structured = await parseStructuredOrRepair({
      base,
      apiKey,
      model,
      rawContent: synthRes.content,
      schemaHint:
        '{"verdictSummary": string, "confidence": "high"|"medium"|"low", "evidenceCards": [{"verdict":"supports"|"challenges"|"nuances","headline":string,"dataPoint":string,"analysis":string,"adoptText":string,"sourceTitle":string,"sourceUrl":string}], "blindSpots": string[], "followUpQuestions": string[], "candidateSnippet": string}',
      lang,
      sessionId: `${documentId}:${blockId}`,
      fetcher,
      validate: (p) => sanitizeModelText(p.verdictSummary, 320).length > 0,
    });
    totalCostNanos += structured.extraCostNanos;

    const parsedSynth = structured.parsed;
    const offlineAnalysis = collectedSources.length === 0;
    const evidenceCards = offlineAnalysis
      ? []
      : verifyEvidenceCards(parsedSynth.evidenceCards, collectedSources);
    const confidence: ResearchPayload['confidence'] = offlineAnalysis
      ? 'low'
      : parsedSynth.confidence === 'high' ||
          parsedSynth.confidence === 'medium' ||
          parsedSynth.confidence === 'low'
        ? parsedSynth.confidence
        : evidenceCards.length > 0
          ? 'medium'
          : 'low';

    const payload: ResearchPayload = {
      queries,
      searchModelUsed: activeSearchModel,
      ...(searchWarning ? { searchWarning } : {}),
      ...(offlineAnalysis ? { offlineAnalysis: true } : {}),
      verdictSummary: sanitizeModelText(parsedSynth.verdictSummary, 320),
      confidence,
      evidenceCards,
      blindSpots: cleanStringList(parsedSynth.blindSpots, 3, 140),
      followUpQuestions: cleanStringList(parsedSynth.followUpQuestions, 2, 140),
      candidateSnippet: offlineAnalysis
        ? ''
        : sanitizeModelText(parsedSynth.candidateSnippet, 280),
      rawSourcesCount: collectedSources.length,
    };

    const entry = await saveWorkbenchEntry(c.env.DB, workspaceHash, {
      documentId,
      blockId,
      blockTextHash,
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
      subtitle?: unknown;
      markup?: unknown;
    }>(c.req.raw, MAX_JSON_BODY_BYTES);

    const documentId = typeof body.documentId === 'string' ? body.documentId.trim() : '';
    const blockId = typeof body.blockId === 'string' ? body.blockId.trim() : '';
    const model = typeof body.model === 'string' ? body.model.trim() : '';
    const uiLang = readLang(body.lang);
    const userPrompt =
      typeof body.userPrompt === 'string' ? body.userPrompt.trim().slice(0, 1200) : '';

    if (!documentId || !blockId) fail(400, 'target_required', 'documentId and blockId are required');
    if (!model) fail(400, 'model_required', 'Select a Norm chat model in Settings first');

    const storedDoc = await getDocument(c.env.DB, workspaceHash, documentId);
    if (!storedDoc) fail(404, 'document_not_found', 'Document not found');

    const markup = body.markup ? parseMarkup(body.markup) : storedDoc.markup;
    const title = readOptionalTitle(body.title, storedDoc.title);
    const subtitle = readOptionalSubtitle(body.subtitle, storedDoc.subtitle);
    const block = findBlockOrThrow(markup.blocks, blockId);
    const blockTextHash = hashBlockText(block.text);
    const lang = detectContentLanguage({
      targetText: block.text,
      userInput: userPrompt,
      title,
      subtitle,
      blocks: markup.blocks,
      fallback: uiLang,
    });
    const styleSamples = await listStyleSamples(c.env.DB, workspaceHash, 6);

    const messages = buildDeductionMessages({
      title,
      subtitle,
      block,
      markup,
      userPrompt,
      styleSamples,
      lang,
    });

    const base = normBase(c.env);
    const res = await normRespond(
      base,
      apiKey,
      {
        model,
        messages,
        temperature: 0.4,
        maxTokens: 16384,
        jsonMode: true,
        sessionId: `${documentId}:${blockId}`,
      },
      fetcher,
    );

    const structured = await parseStructuredOrRepair({
      base,
      apiKey,
      model,
      rawContent: res.content,
      schemaHint: BRANCH_SCHEMA_HINT,
      lang,
      sessionId: `${documentId}:${blockId}`,
      fetcher,
      validate: hasUsableBranch,
    });

    const parsed = structured.parsed;
    const branches = normalizeCandidateBranches(parsed.branches, lang);
    if (branches.length === 0) {
      fail(
        502,
        'model_invalid_structured_output',
        lang === 'zh'
          ? '模型未返回有效候选判断分支，请重试或切换模型。'
          : 'Model returned no usable candidate claims. Please retry or switch models.',
      );
    }

    const payload: DeductionPayload = {
      mode: 'deduction',
      coreTension: sanitizeModelText(parsed.coreTension, 220),
      framingNote: sanitizeModelText(parsed.framingNote, 200),
      branches,
      missingVariables: cleanStringList(parsed.missingVariables, 3, 140),
    };

    const entry = await saveWorkbenchEntry(c.env.DB, workspaceHash, {
      documentId,
      blockId,
      blockTextHash,
      kind: 'deduction',
      prompt: userPrompt || block.text.slice(0, 280),
      payload,
      model: res.model,
      costNanos: res.costNanos + structured.extraCostNanos,
    });

    return c.json({ entry });
  });

  ai.post('/ai/induce', async (c) => {
    const workspaceHash = await requireWorkspaceHash(c.req.raw);
    const apiKey = requireNormApiKey(c.req.raw);
    const body = await readJsonBody<{
      documentId?: unknown;
      blockIds?: unknown;
      model?: unknown;
      userPrompt?: unknown;
      lang?: unknown;
      title?: unknown;
      subtitle?: unknown;
      markup?: unknown;
    }>(c.req.raw, MAX_JSON_BODY_BYTES);

    const documentId = typeof body.documentId === 'string' ? body.documentId.trim() : '';
    const model = typeof body.model === 'string' ? body.model.trim() : '';
    const uiLang = readLang(body.lang);
    const userPrompt =
      typeof body.userPrompt === 'string' ? body.userPrompt.trim().slice(0, 1200) : '';

    if (!documentId) fail(400, 'document_required', 'documentId is required');
    if (!model) fail(400, 'model_required', 'Select a Norm chat model in Settings first');

    const rawIds = Array.isArray(body.blockIds)
      ? body.blockIds
          .filter((id): id is string => typeof id === 'string')
          .map((id) => id.trim())
          .filter((id) => id.length > 0)
      : [];
    const uniqueIds = Array.from(new Set(rawIds));
    if (uniqueIds.length < 2) {
      fail(
        400,
        'induction_requires_multiple_facts',
        'Select at least 2 non-empty facts to run bottom-up induction',
      );
    }
    if (uniqueIds.length > 20) {
      fail(400, 'too_many_selected_facts', 'Select at most 20 facts per induction run');
    }

    const storedDoc = await getDocument(c.env.DB, workspaceHash, documentId);
    if (!storedDoc) fail(404, 'document_not_found', 'Document not found');

    const markup = body.markup ? parseMarkup(body.markup) : storedDoc.markup;
    const title = readOptionalTitle(body.title, storedDoc.title);
    const subtitle = readOptionalSubtitle(body.subtitle, storedDoc.subtitle);

    const idSet = new Set(uniqueIds);
    for (const id of uniqueIds) {
      findBlockOrThrow(markup.blocks, id);
    }
    const selectedBlocks = markup.blocks.filter((b) => idSet.has(b.id));
    const orderedIds = selectedBlocks.map((b) => b.id);
    const combinedText = selectedBlocks.map((b) => b.text.trim()).join('\n');
    const blockTextHash = hashBlockText(
      selectedBlocks.map((b) => `${b.id}:${b.text.trim()}`).join('\n'),
    );

    const lang = detectContentLanguage({
      targetText: combinedText,
      userInput: userPrompt,
      title,
      subtitle,
      blocks: markup.blocks,
      fallback: uiLang,
    });
    const styleSamples = await listStyleSamples(c.env.DB, workspaceHash, 6);

    const messages = buildInductionMessages({
      title,
      subtitle,
      selectedBlocks,
      markup,
      userPrompt,
      styleSamples,
      lang,
    });

    const base = normBase(c.env);
    const sessionId = `${documentId}:induce:${orderedIds[0]}`;
    const res = await normRespond(
      base,
      apiKey,
      {
        model,
        messages,
        temperature: 0.35,
        maxTokens: 16384,
        jsonMode: true,
        sessionId,
      },
      fetcher,
    );

    const structured = await parseStructuredOrRepair({
      base,
      apiKey,
      model,
      rawContent: res.content,
      schemaHint: BRANCH_SCHEMA_HINT,
      lang,
      sessionId,
      fetcher,
      validate: hasUsableBranch,
    });

    const parsed = structured.parsed;
    const branches = normalizeCandidateBranches(parsed.branches, lang);
    if (branches.length === 0) {
      fail(
        502,
        'model_invalid_structured_output',
        lang === 'zh'
          ? '模型未从所选事实中返回有效候选判断，请重试或切换模型。'
          : 'Model returned no usable induced claims from the selected facts. Please retry or switch models.',
      );
    }

    const payload: DeductionPayload = {
      mode: 'induction',
      sourceFactIds: orderedIds,
      sourceFactPreviews: selectedBlocks.map((b) => b.text.trim().slice(0, 90)),
      coreTension: sanitizeModelText(parsed.coreTension, 220),
      framingNote: sanitizeModelText(parsed.framingNote, 200),
      branches,
      missingVariables: cleanStringList(parsed.missingVariables, 3, 140),
    };

    const entry = await saveWorkbenchEntry(c.env.DB, workspaceHash, {
      documentId,
      blockId: orderedIds[0],
      blockTextHash,
      kind: 'deduction',
      prompt: userPrompt || `Induce from ${orderedIds.length} facts`,
      payload,
      model: res.model,
      costNanos: res.costNanos + structured.extraCostNanos,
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
      subtitle?: unknown;
      markup?: unknown;
    }>(c.req.raw, MAX_JSON_BODY_BYTES);

    const documentId = typeof body.documentId === 'string' ? body.documentId.trim() : '';
    const blockId = typeof body.blockId === 'string' ? body.blockId.trim() : '';
    const model = typeof body.model === 'string' ? body.model.trim() : '';
    const message = typeof body.message === 'string' ? body.message.trim().slice(0, 2000) : '';
    const uiLang = readLang(body.lang);

    if (!documentId || !blockId) fail(400, 'target_required', 'documentId and blockId are required');
    if (!model) fail(400, 'model_required', 'Select a Norm chat model in Settings first');
    if (!message) fail(400, 'message_required', 'Enter a question or thought to discuss');

    const storedDoc = await getDocument(c.env.DB, workspaceHash, documentId);
    if (!storedDoc) fail(404, 'document_not_found', 'Document not found');

    const markup = body.markup ? parseMarkup(body.markup) : storedDoc.markup;
    const title = readOptionalTitle(body.title, storedDoc.title);
    const subtitle = readOptionalSubtitle(body.subtitle, storedDoc.subtitle);
    const block = findBlockOrThrow(markup.blocks, blockId);
    const blockTextHash = hashBlockText(block.text);
    const lang = detectContentLanguage({
      targetText: block.text,
      userInput: message,
      title,
      subtitle,
      blocks: markup.blocks,
      fallback: uiLang,
    });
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
          .map((h) => ({ role: h.role, content: h.content.slice(0, 2000) }))
      : [];

    const messages = buildDialogueMessages({
      title,
      subtitle,
      block,
      markup,
      history,
      userMessage: message,
      styleSamples,
      lang,
    });

    const base = normBase(c.env);
    const res = await normRespond(
      base,
      apiKey,
      {
        model,
        messages,
        temperature: 0.35,
        maxTokens: 8192,
        jsonMode: true,
        sessionId: `${documentId}:${blockId}`,
      },
      fetcher,
    );

    const structured = await parseStructuredOrRepair({
      base,
      apiKey,
      model,
      rawContent: res.content,
      schemaHint:
        '{"reply": string, "candidateSnippet": string | null, "sharpQuestion": string}',
      lang,
      sessionId: `${documentId}:${blockId}`,
      fetcher,
      validate: (p) => sanitizeModelText(p.reply, 900).length > 0,
    });

    const parsed = structured.parsed;
    const candidateSnippet = sanitizeModelText(parsed.candidateSnippet, 280);
    const payload: DialoguePayload = {
      userMessage: message,
      reply: sanitizeModelText(parsed.reply, 900),
      candidateSnippet: candidateSnippet || null,
      sharpQuestion: sanitizeModelText(parsed.sharpQuestion, 180),
    };

    const entry = await saveWorkbenchEntry(c.env.DB, workspaceHash, {
      documentId,
      blockId,
      blockTextHash,
      kind: 'dialogue',
      prompt: message,
      payload,
      model: res.model,
      costNanos: res.costNanos + structured.extraCostNanos,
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
      subtitle?: unknown;
      markup?: unknown;
    }>(c.req.raw, MAX_JSON_BODY_BYTES);

    const documentId = typeof body.documentId === 'string' ? body.documentId.trim() : '';
    const model = typeof body.model === 'string' ? body.model.trim() : '';
    const uiLang = readLang(body.lang);

    if (!documentId) fail(400, 'document_required', 'documentId is required');
    if (!model) fail(400, 'model_required', 'Select a Norm chat model in Settings first');

    const storedDoc = await getDocument(c.env.DB, workspaceHash, documentId);
    if (!storedDoc) fail(404, 'document_not_found', 'Document not found');

    const markup = body.markup ? parseMarkup(body.markup) : storedDoc.markup;
    const title = readOptionalTitle(body.title, storedDoc.title);
    const subtitle = readOptionalSubtitle(body.subtitle, storedDoc.subtitle);
    const stats = computeDocumentStats(markup);
    if (stats.totalChars < 20) {
      fail(400, 'document_too_short', 'Write a few sentences before running a structure audit');
    }

    const lang = detectContentLanguage({
      title,
      subtitle,
      blocks: markup.blocks,
      fallback: uiLang,
    });

    const base = normBase(c.env);
    const messages = buildStructureAuditMessages({ title, subtitle, markup, stats, lang });
    const res = await normRespond(
      base,
      apiKey,
      {
        model,
        messages,
        temperature: 0.25,
        maxTokens: 16384,
        jsonMode: true,
        sessionId: `${documentId}:audit`,
      },
      fetcher,
    );

    const structured = await parseStructuredOrRepair({
      base,
      apiKey,
      model,
      rawContent: res.content,
      schemaHint:
        '{"overallSummary": string, "thesisClarity": "sharp"|"mixed"|"diffuse", "argumentSplits": [{"blockId":string,"section":string,"severity":"high"|"medium"|"low","issue":string,"suggestion":string}], "balanceIssues": [...], "unsupportedClaims": [...], "nextActions": string[]}',
      lang,
      sessionId: `${documentId}:audit`,
      fetcher,
      validate: (p) => sanitizeModelText(p.overallSummary, 320).length > 0,
    });

    const parsed = structured.parsed;
    const parseIssues = (raw: unknown): StructureAuditPayload['argumentSplits'] =>
      Array.isArray(raw)
        ? raw
            .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
            .slice(0, 5)
            .map((i) => ({
              blockId: typeof i.blockId === 'string' ? i.blockId.trim() : '',
              section: sanitizeModelText(i.section, 70),
              severity: (i.severity === 'high' || i.severity === 'medium' || i.severity === 'low'
                ? i.severity
                : 'medium') as 'high' | 'medium' | 'low',
              issue: sanitizeModelText(i.issue, 200),
              suggestion: sanitizeModelText(i.suggestion, 200),
            }))
            .filter((i) => i.issue.length > 0 || i.suggestion.length > 0)
        : [];

    const payload: StructureAuditPayload = {
      overallSummary: sanitizeModelText(parsed.overallSummary, 320),
      thesisClarity:
        parsed.thesisClarity === 'sharp' ||
        parsed.thesisClarity === 'mixed' ||
        parsed.thesisClarity === 'diffuse'
          ? parsed.thesisClarity
          : 'mixed',
      argumentSplits: parseIssues(parsed.argumentSplits),
      balanceIssues: parseIssues(parsed.balanceIssues),
      unsupportedClaims: parseIssues(parsed.unsupportedClaims),
      nextActions: cleanStringList(parsed.nextActions, 4, 160),
    };

    const docFingerprint = hashBlockText(
      [title, subtitle, ...markup.blocks.map((b) => `${b.id}:${b.kind}:${b.depth}:${b.text}`)].join('\n'),
    );

    const entry = await saveWorkbenchEntry(c.env.DB, workspaceHash, {
      documentId,
      blockId: '__document__',
      blockTextHash: docFingerprint,
      kind: 'audit',
      prompt: 'Full-document structure audit',
      payload,
      model: res.model,
      costNanos: res.costNanos + structured.extraCostNanos,
    });

    return c.json({ entry, stats });
  });

  return ai;
}
