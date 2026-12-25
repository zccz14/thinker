import { describe, expect, it } from 'vitest';
import { stripReasoningMarkup } from '../src/norm';
import {
  PLAIN_LANGUAGE_DISCIPLINE,
  PLAIN_LANGUAGE_DISCIPLINE_ZH,
  buildDeductionMessages,
  buildInductionMessages,
  buildResearchSynthesisMessages,
  clampText,
  detectContentLanguage,
  extractJsonFromModelOutput,
  formatStyleCalibration,
  looksLikeChainOfThought,
  verifyEvidenceCards,
} from '../src/prompts';

describe('Prompt Grounding, Induction, Language Detection & Plain Language Discipline', () => {
  it('filters out hallucinated citation URLs, preserves raw sourceExcerpt, and synthesizes adoptText', () => {
    const realSources = [
      {
        url: 'https://example.org/study-2026',
        title: 'Empirical Study 2026',
        snippet: 'Full empirical excerpt: 42% of reviewed teams reported faster proof synthesis.',
      },
    ];
    const llmCards = [
      {
        verdict: 'supports',
        headline: 'Grounded result',
        dataPoint: '42%',
        analysis: 'Supports claim',
        sourceTitle: 'Empirical Study 2026',
        sourceUrl: 'https://example.org/study-2026',
      },
      {
        verdict: 'challenges',
        headline: 'Fabricated study',
        dataPoint: '99%',
        analysis: 'Hallucinated URL',
        sourceTitle: 'Fake Source',
        sourceUrl: 'https://hallucinated.example.com/nope',
      },
    ];

    const verified = verifyEvidenceCards(llmCards, realSources);
    expect(verified).toHaveLength(1);
    expect(verified[0].sourceUrl).toBe('https://example.org/study-2026');
    expect(verified[0].sourceExcerpt).toContain('42% of reviewed teams');
    expect(verified[0].adoptText).toContain('Grounded result');
    expect(verified[0].adoptText).toContain('42%');
  });

  it('keeps up to 6 verified fact cards with explicit adoptText for multi-select picking', () => {
    const sources = Array.from({ length: 7 }, (_, i) => ({
      url: `https://example.org/src-${i + 1}`,
      title: `Source ${i + 1}`,
      snippet: `Excerpt ${i + 1}`,
    }));
    const rawCards = sources.map((s, i) => ({
      verdict: i % 2 === 0 ? 'supports' : 'nuances',
      headline: `Finding ${i + 1}`,
      dataPoint: `Metric ${i + 1}`,
      analysis: `Analysis ${i + 1}`,
      adoptText: `Direct fact statement ${i + 1}.`,
      sourceTitle: s.title,
      sourceUrl: s.url,
    }));

    const verified = verifyEvidenceCards(rawCards, sources);
    expect(verified).toHaveLength(6);
    expect(verified[0].adoptText).toBe('Direct fact statement 1.');
    expect(verified[5].sourceExcerpt).toBe('Excerpt 6');
  });

  it('auto-detects Chinese vs English from article content independent of UI locale', () => {
    expect(
      detectContentLanguage({
        targetText: 'Notion / 飞书云文档主要要解决的是云文档协作，托管的问题，而不是深度思考的论证工具。',
        fallback: 'en',
      }),
    ).toBe('zh');

    expect(
      detectContentLanguage({
        targetText: 'Thinker (沉思者) isolates AI reasoning from the main canvas.',
        fallback: 'zh',
      }),
    ).toBe('en');

    expect(
      detectContentLanguage({
        targetText: '2026?',
        title: '为什么需要新的思维工具',
        blocks: [{ text: '现有工具过于强调排版而忽视逻辑结构。' }],
        fallback: 'en',
      }),
    ).toBe('zh');
  });

  it('builds bilingual deduction, induction, and verification prompts using the three atoms', () => {
    const zhMsgs = buildDeductionMessages({
      title: '测试思考',
      block: { id: 'b1', kind: 'question', depth: 0, text: '为什么团队协作文档不适合深度论证？', origin: 'human', updatedAt: '' },
      markup: {
        schema: 'thinker-markup/v3',
        blocks: [{ id: 'b1', kind: 'question', depth: 0, text: '为什么团队协作文档不适合深度论证？', origin: 'human', updatedAt: '' }],
      },
      userPrompt: '',
      styleSamples: [],
      lang: 'zh',
    });
    expect(zhMsgs[0].content).toContain(PLAIN_LANGUAGE_DISCIPLINE_ZH);
    expect(zhMsgs[0].content).toContain('正交判断生成器');
    expect(zhMsgs[0].content).toContain('"axis": string');

    const enMsgs = buildDeductionMessages({
      title: 'Test Thinking',
      block: { id: 'b1', kind: 'question', depth: 0, text: 'Why do chat tools fragment reasoning?', origin: 'human', updatedAt: '' },
      markup: {
        schema: 'thinker-markup/v3',
        blocks: [{ id: 'b1', kind: 'question', depth: 0, text: 'Why do chat tools fragment reasoning?', origin: 'human', updatedAt: '' }],
      },
      userPrompt: '',
      styleSamples: [],
      lang: 'en',
    });
    expect(enMsgs[0].content).toContain(PLAIN_LANGUAGE_DISCIPLINE);
    expect(enMsgs[0].content).toContain('orthogonal candidate Claims');
    expect(enMsgs[0].content).toContain('"axis": string');

    const f1 = { id: 'f1', kind: 'fact' as const, depth: 0 as const, text: '案例 A：改定价后留存跌了 18%。', origin: 'human' as const, updatedAt: '' };
    const f2 = { id: 'f2', kind: 'fact' as const, depth: 0 as const, text: '案例 B：竞品降价后小客户流失更快。', origin: 'human' as const, updatedAt: '' };
    const induceZh = buildInductionMessages({
      title: '定价归因',
      selectedBlocks: [f1, f2],
      markup: { schema: 'thinker-markup/v3', blocks: [f1, f2] },
      userPrompt: '找出共同机制',
      styleSamples: [],
      lang: 'zh',
    });
    expect(induceZh[0].content).toContain('自下而上归纳引擎');
    expect(induceZh[1].content).toContain('[事实 1 | f1]');
    expect(induceZh[1].content).toContain('[事实 2 | f2]');
    expect(induceZh[1].content).toContain('找出共同机制');

    const researchZh = buildResearchSynthesisMessages({
      title: '云文档与思考工具',
      block: { id: 'b1', kind: 'claim', depth: 0, text: '飞书云文档核心解决协作问题', origin: 'human', updatedAt: '' },
      markup: {
        schema: 'thinker-markup/v3',
        blocks: [{ id: 'b1', kind: 'claim', depth: 0, text: '飞书云文档核心解决协作问题', origin: 'human', updatedAt: '' }],
      },
      userFocus: '',
      sources: [],
      styleSamples: [],
      lang: 'zh',
    });
    expect(researchZh[0].content).toContain('verdictSummary 严格控制在 1–2 句短话');
    expect(researchZh[0].content).toContain('"adoptText":string');
  });

  it('injects AI->Human rewrite pairs into style calibration prompt', () => {
    const block = formatStyleCalibration(
      [
        {
          id: 'sty_1',
          aiText: 'It is worth noting that this paradigm shift fundamentally transforms workflows.',
          humanText: 'This breaks the old workflow.',
          pinned: true,
        },
      ],
      'en',
    );
    expect(block).toContain('AUTHOR VOICE CALIBRATION');
    expect(block).toContain('This breaks the old workflow.');
  });

  it('strips reasoning tags and rescues final JSON even after noisy CoT preambles', () => {
    const withThink = '<think>We need to verify {x}. Source 1: foo</think>\n```json\n{"queries":["飞书云文档 定位","Notion 协作"]}\n```';
    expect(stripReasoningMarkup(withThink)).not.toContain('We need to verify');
    expect(extractJsonFromModelOutput(withThink).queries).toEqual(['飞书云文档 定位', 'Notion 协作']);

    const withUnclosedThink = 'Final text<think>truncated internal thoughts...';
    expect(stripReasoningMarkup(withUnclosedThink)).toBe('Final text');

    const noisyPreamble =
      'We need to verify the claim {draft}. Source 1: Notion docs.\n{"verdictSummary":"事实支持该判断。","confidence":"high"}';
    expect(extractJsonFromModelOutput(noisyPreamble)).toEqual({
      verdictSummary: '事实支持该判断。',
      confidence: 'high',
    });
  });

  it('detects raw chain-of-thought scratchpads and clamps verbose text cleanly', () => {
    expect(
      looksLikeChainOfThought(
        'We need to verify the claim: Notion/Feishu docs mainly solve cloud collaboration. Source 1: Notion...',
      ),
    ).toBe(true);
    expect(looksLikeChainOfThought('事实基本支持该判断，但两款产品近年也在补齐知识库能力。')).toBe(false);

    const longSentence = '第一句结论很明确。第二句补充了边界条件。第三句展开了过多细节导致篇幅超出了右侧窄栏的阅读预算。';
    const clamped = clampText(longSentence, 26);
    expect(clamped.length).toBeLessThanOrEqual(26);
    expect(clamped.endsWith('。')).toBe(true);
  });
});
