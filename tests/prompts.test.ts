import { describe, expect, it } from 'vitest';
import {
  PLAIN_LANGUAGE_DISCIPLINE,
  buildDeductionMessages,
  extractJsonFromModelOutput,
  formatStyleCalibration,
  verifyEvidenceCards,
} from '../src/prompts';

describe('Prompt Grounding, Plain Language Discipline & Style Calibration', () => {
  it('filters out hallucinated citation URLs not present in Norm search results', () => {
    const realSources = [
      { url: 'https://example.org/study-2026', title: 'Empirical Study 2026', snippet: 'Key metric 42%' },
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
  });

  it('embeds plain-language anti-fluff discipline in deduction prompts', () => {
    const msgs = buildDeductionMessages({
      title: 'Test Proof',
      block: { id: 'b1', kind: 'hypothesis', depth: 0, text: 'Claim A', origin: 'human', updatedAt: '' },
      markup: {
        schema: 'thinker-markup/v2',
        blocks: [{ id: 'b1', kind: 'hypothesis', depth: 0, text: 'Claim A', origin: 'human', updatedAt: '' }],
      },
      userPrompt: '',
      styleSamples: [],
      lang: 'zh',
    });
    expect(msgs[0].content).toContain(PLAIN_LANGUAGE_DISCIPLINE);
    expect(msgs[0].content).toContain('FORBID ornate rhetoric');
  });

  it('injects AI->Human rewrite pairs into style calibration prompt', () => {
    const block = formatStyleCalibration([
      {
        id: 'sty_1',
        aiText: 'It is worth noting that this paradigm shift fundamentally transforms workflows.',
        humanText: 'This breaks the old workflow.',
        pinned: true,
      },
    ]);
    expect(block).toContain('AUTHOR VOICE CALIBRATION');
    expect(block).toContain('This breaks the old workflow.');
  });

  it('extracts JSON from fenced markdown model output', () => {
    const parsed = extractJsonFromModelOutput('Sure!\n```json\n{"queries":["a","b"]}\n```');
    expect(parsed.queries).toEqual(['a', 'b']);
  });
});
