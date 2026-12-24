import { describe, expect, it } from 'vitest';
import { hashBlockText as backendHashBlockText } from '../src/http';
import { hashBlockText as frontendHashBlockText } from '../web/src/lib/markup';
import {
  computeDocumentStats,
  exportCleanMarkdown,
  extractStyleEdits,
  isMeaningfulStyleEdit,
  parseMarkup,
  sanitizeHttpUrl,
  upgradeStoredMarkup,
  type ThinkerMarkupV2,
} from '../src/markup';

describe('Thinker Markup v2 (Proof Primitives)', () => {
  it('enforces 6 logical primitives and rejects legacy structuralist kinds on write', () => {
    expect(() =>
      parseMarkup({
        schema: 'thinker-markup/v2',
        blocks: [{ id: 'b1', kind: 'h2', depth: 0, text: 'Heading', origin: 'human', updatedAt: '' }],
      }),
    ).toThrow(/Unsupported logical component kind/i);

    expect(() =>
      parseMarkup({
        schema: 'thinker-markup/v1',
        blocks: [],
      }),
    ).toThrow(/thinker-markup\/v2/i);
  });

  it('smoothly upgrades stored legacy v1 rows on read without losing provenance', () => {
    const upgraded = upgradeStoredMarkup({
      schema: 'thinker-markup/v1',
      blocks: [
        { id: 'b1', kind: 'h2', text: 'Section split', origin: 'human', updatedAt: '2026-12-24T00:00:00Z' },
        { id: 'b2', kind: 'paragraph', text: 'Mechanism step', origin: 'human', updatedAt: '2026-12-24T00:00:00Z' },
      ],
    });
    expect(upgraded.schema).toBe('thinker-markup/v2');
    expect(upgraded.blocks[0].kind).toBe('breakdown');
    expect(upgraded.blocks[1].kind).toBe('explanation');
  });

  it('enforces provenance transitions & detects hypotheses missing evidence', () => {
    const parsed = parseMarkup({
      schema: 'thinker-markup/v2',
      blocks: [
        { id: 'q1', kind: 'question', depth: 0, text: 'Does X hold?', origin: 'human', updatedAt: '' },
        { id: 'h1', kind: 'hypothesis', depth: 0, text: 'X holds under Y.', origin: 'human', updatedAt: '' },
        {
          id: 'e1',
          kind: 'explanation',
          depth: 1,
          text: 'Plain mechanism rewrite.',
          origin: 'ai_adopted',
          aiSource: {
            originalText: 'Verbose AI prose explaining the mechanism in overly ornate terms.',
            workbenchKind: 'deduction',
            adoptedAt: '2026-12-24T00:00:00Z',
          },
          updatedAt: '',
        },
        { id: 'o1', kind: 'open', depth: 0, text: 'What happens if Y fails?', origin: 'human', updatedAt: '' },
      ],
    });

    expect(parsed.blocks[2].origin).toBe('human_edited_ai');
    const edits = extractStyleEdits(parsed);
    expect(edits).toHaveLength(1);

    const stats = computeDocumentStats(parsed);
    expect(stats.countsByKind.question).toBe(1);
    expect(stats.countsByKind.hypothesis).toBe(1);
    expect(stats.countsByKind.open).toBe(1);
    expect(stats.countsByKind.evidence).toBe(0);
    expect(stats.unsupportedHypothesisIds).toEqual(['h1']);
    expect(isMeaningfulStyleEdit('Same plain text', '  Same   plain   text  ')).toBe(false);
  });

  it('exports clean plain Markdown with references and explicit Open problems, zero provenance leakage', () => {
    const markup: ThinkerMarkupV2 = {
      schema: 'thinker-markup/v2',
      blocks: [
        { id: 'q1', kind: 'question', depth: 0, text: 'Why do proofs beat prose?', origin: 'human', updatedAt: '' },
        { id: 'h1', kind: 'hypothesis', depth: 0, text: 'Explicit nodes expose missing evidence.', origin: 'human', updatedAt: '' },
        { id: 'd1', kind: 'breakdown', depth: 1, text: 'Case 1: empirical claims.', origin: 'human', updatedAt: '' },
        {
          id: 'ev1',
          kind: 'evidence',
          depth: 1,
          text: 'Study A measured 68% fewer unsupported leaps.',
          origin: 'human_edited_ai',
          aiSource: {
            originalText: 'AI raw draft',
            workbenchKind: 'research',
            adoptedAt: '',
            sources: [{ title: 'Study A', url: 'https://example.org/study-a' }],
          },
          updatedAt: '',
        },
        { id: 'o1', kind: 'open', depth: 0, text: 'How does this scale past 50 steps?', origin: 'human', updatedAt: '' },
      ],
    };

    const md = exportCleanMarkdown('Proofs vs Prose', 'Scope: analytical essays.', markup);
    expect(md).toContain('# Proofs vs Prose');
    expect(md).toContain('## Why do proofs beat prose?');
    expect(md).toContain('**Explicit nodes expose missing evidence.**');
    expect(md).toContain('Study A measured 68% fewer unsupported leaps. [1]');
    expect(md).toContain('> [Open] How does this scale past 50 steps?');
    expect(md).toContain('[1]: https://example.org/study-a "Study A"');
    expect(md).not.toContain('human_edited_ai');
    expect(md).not.toContain('thinker-markup');
  });

  it('sanitizes non-http URLs, formats multi-citations with spaces [1] [2], and stops branch evidence at sibling boundaries', () => {
    expect(sanitizeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeHttpUrl('data:text/html,hi')).toBeNull();
    expect(sanitizeHttpUrl('https://example.org/data')).toBe('https://example.org/data');

    expect(backendHashBlockText('Hello   world')).toBe(frontendHashBlockText('Hello world'));

    // Unsafe URLs fail closed with 400 in parseMarkup
    expect(() =>
      parseMarkup({
        schema: 'thinker-markup/v2',
        blocks: [
          {
            id: 'ev_bad',
            kind: 'evidence',
            depth: 1,
            text: 'Malicious source.',
            origin: 'ai_adopted',
            aiSource: {
              originalText: 'Malicious source.',
              workbenchKind: 'research',
              adoptedAt: '2026-12-24T00:00:00Z',
              sources: [{ title: 'Bad', url: 'javascript:alert(1)' }],
            },
            updatedAt: '',
          },
        ],
      }),
    ).toThrow(/http/i);

    const parsed = parseMarkup({
      schema: 'thinker-markup/v2',
      blocks: [
        { id: 'h1', kind: 'hypothesis', depth: 0, text: 'First claim without evidence.', origin: 'human', updatedAt: '' },
        { id: 'h2', kind: 'hypothesis', depth: 0, text: 'Second claim with evidence.', origin: 'human', updatedAt: '' },
        {
          id: 'ev2',
          kind: 'evidence',
          depth: 1,
          text: 'Evidence belongs strictly to h2, not h1.',
          origin: 'ai_adopted',
          aiSource: {
            originalText: 'Evidence belongs strictly to h2, not h1.',
            workbenchKind: 'research',
            adoptedAt: '2026-12-24T00:00:00Z',
            sources: [
              { title: 'S1', url: 'https://example.org/1' },
              { title: 'S2', url: 'https://example.org/2' },
            ],
          },
          updatedAt: '',
        },
      ],
    });

    expect(parsed.blocks[2].aiSource?.sources?.map((s) => s.url)).toEqual([
      'https://example.org/1',
      'https://example.org/2',
    ]);

    const stats = computeDocumentStats(parsed);
    expect(stats.unsupportedHypothesisIds).toEqual(['h1']);

    const md = exportCleanMarkdown('Multi Cite', '', parsed);
    expect(md).toContain('[1] [2]');
    expect(md).not.toContain('[1][2]');
  });

});
