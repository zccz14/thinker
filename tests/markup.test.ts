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
  type ThinkerMarkup,
} from '../src/markup';

describe('Thinker Markup v3 (Three First-Principles Atoms)', () => {
  it('enforces the 3 universal atoms and rejects legacy schemas/kinds on write', () => {
    expect(() =>
      parseMarkup({
        schema: 'thinker-markup/v3',
        blocks: [{ id: 'b1', kind: 'hypothesis', depth: 0, text: 'Legacy kind', origin: 'human', updatedAt: '' }],
      }),
    ).toThrow(/Unsupported atom kind/i);

    expect(() =>
      parseMarkup({
        schema: 'thinker-markup/v2',
        blocks: [],
      }),
    ).toThrow(/thinker-markup\/v3/i);

    expect(() =>
      parseMarkup({
        schema: 'thinker-markup/v1',
        blocks: [],
      }),
    ).toThrow(/thinker-markup\/v3/i);
  });

  it('smoothly upgrades stored legacy v1 and v2 rows to v3 on read without losing provenance or citations', () => {
    const fromV1 = upgradeStoredMarkup({
      schema: 'thinker-markup/v1',
      blocks: [
        { id: 'v1_q', kind: 'question', text: 'Why?', origin: 'human', updatedAt: '2026-12-24T00:00:00Z' },
        { id: 'v1_f', kind: 'quote', text: 'Observed quote', origin: 'human', updatedAt: '2026-12-24T00:00:00Z' },
        { id: 'v1_c', kind: 'paragraph', text: 'Paragraph claim', origin: 'human', updatedAt: '2026-12-24T00:00:00Z' },
      ],
    });
    expect(fromV1.schema).toBe('thinker-markup/v3');
    expect(fromV1.blocks.map((b) => b.kind)).toEqual(['question', 'fact', 'claim']);

    const fromV2 = upgradeStoredMarkup({
      schema: 'thinker-markup/v2',
      blocks: [
        { id: 'v2_q', kind: 'question', depth: 0, text: 'Root question?', origin: 'human', updatedAt: '' },
        { id: 'v2_h', kind: 'hypothesis', depth: 0, text: 'Main claim.', origin: 'human', updatedAt: '' },
        { id: 'v2_b', kind: 'breakdown', depth: 1, text: 'Sub split.', origin: 'human', updatedAt: '' },
        { id: 'v2_x', kind: 'explanation', depth: 1, text: 'Mechanism.', origin: 'human', updatedAt: '' },
        {
          id: 'v2_e',
          kind: 'evidence',
          depth: 1,
          text: 'Empirical sample.',
          origin: 'ai_adopted',
          aiSource: {
            originalText: 'Empirical sample.',
            workbenchKind: 'research',
            adoptedAt: '2026-12-24T00:00:00Z',
            sources: [{ title: 'Paper', url: 'https://example.org/paper' }],
          },
          updatedAt: '',
        },
        { id: 'v2_o', kind: 'open', depth: 0, text: 'Unresolved edge case?', origin: 'human', updatedAt: '' },
      ],
    });
    expect(fromV2.schema).toBe('thinker-markup/v3');
    expect(fromV2.blocks.map((b) => b.kind)).toEqual([
      'question',
      'claim',
      'claim',
      'claim',
      'fact',
      'question',
    ]);
    expect(fromV2.blocks[4].aiSource?.sources?.[0].url).toBe('https://example.org/paper');
  });

  it('enforces provenance transitions and detects unsupported claims across both induction and deduction', () => {
    const parsed = parseMarkup({
      schema: 'thinker-markup/v3',
      blocks: [
        { id: 'f1', kind: 'fact', depth: 0, text: 'Sample A dropped 40% after change.', origin: 'human', updatedAt: '' },
        { id: 'f2', kind: 'fact', depth: 0, text: 'Sample B dropped 35% after change.', origin: 'human', updatedAt: '' },
        {
          id: 'c_ind',
          kind: 'claim',
          depth: 0,
          text: 'Plain induced claim from samples A and B.',
          origin: 'ai_adopted',
          aiSource: {
            originalText: 'Verbose AI prose stating the induced generalization across samples.',
            workbenchKind: 'induction',
            adoptedAt: '2026-12-25T00:00:00Z',
          },
          updatedAt: '',
        },
        { id: 'q1', kind: 'question', depth: 0, text: 'Does X hold in market Z?', origin: 'human', updatedAt: '' },
        { id: 'c_ungrounded', kind: 'claim', depth: 0, text: 'X holds everywhere.', origin: 'human', updatedAt: '' },
      ],
    });

    expect(parsed.blocks[2].origin).toBe('human_edited_ai');
    const edits = extractStyleEdits(parsed);
    expect(edits).toHaveLength(1);

    const stats = computeDocumentStats(parsed);
    expect(stats.countsByKind.fact).toBe(2);
    expect(stats.countsByKind.claim).toBe(2);
    expect(stats.countsByKind.question).toBe(1);
    // c_ind is supported inductively by f1 & f2; c_ungrounded has no local facts
    expect(stats.unsupportedClaimIds).toEqual(['c_ungrounded']);
    expect(isMeaningfulStyleEdit('Same plain text', '  Same   plain   text  ')).toBe(false);
  });

  it('exports clean plain Markdown with references and zero provenance leakage', () => {
    const markup: ThinkerMarkup = {
      schema: 'thinker-markup/v3',
      blocks: [
        { id: 'q1', kind: 'question', depth: 0, text: 'Why do three atoms beat prose?', origin: 'human', updatedAt: '' },
        { id: 'c1', kind: 'claim', depth: 0, text: 'Separating facts from claims exposes leaps immediately.', origin: 'human', updatedAt: '' },
        {
          id: 'f1',
          kind: 'fact',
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
        { id: 'q2', kind: 'question', depth: 0, text: 'How does this scale past 50 atoms?', origin: 'human', updatedAt: '' },
      ],
    };

    const md = exportCleanMarkdown('Three Atoms', 'Scope: analytical thinking.', markup);
    expect(md).toContain('# Three Atoms');
    expect(md).toContain('## Why do three atoms beat prose?');
    expect(md).toContain('**Separating facts from claims exposes leaps immediately.**');
    expect(md).toContain('Study A measured 68% fewer unsupported leaps. [1]');
    expect(md).toContain('## How does this scale past 50 atoms?');
    expect(md).toContain('[1]: https://example.org/study-a "Study A"');
    expect(md).not.toContain('human_edited_ai');
    expect(md).not.toContain('thinker-markup');
  });

  it('sanitizes non-http URLs, formats multi-citations with spaces [1] [2], and isolates deductive fact scopes', () => {
    expect(sanitizeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeHttpUrl('data:text/html,hi')).toBeNull();
    expect(sanitizeHttpUrl('https://example.org/data')).toBe('https://example.org/data');

    expect(backendHashBlockText('Hello   world')).toBe(frontendHashBlockText('Hello world'));

    expect(() =>
      parseMarkup({
        schema: 'thinker-markup/v3',
        blocks: [
          {
            id: 'f_bad',
            kind: 'fact',
            depth: 1,
            text: 'Malicious source.',
            origin: 'ai_adopted',
            aiSource: {
              originalText: 'Malicious source.',
              workbenchKind: 'research',
              adoptedAt: '2026-12-25T00:00:00Z',
              sources: [{ title: 'Bad', url: 'javascript:alert(1)' }],
            },
            updatedAt: '',
          },
        ],
      }),
    ).toThrow(/http/i);

    const parsed = parseMarkup({
      schema: 'thinker-markup/v3',
      blocks: [
        { id: 'c1', kind: 'claim', depth: 0, text: 'First claim without facts.', origin: 'human', updatedAt: '' },
        { id: 'c2', kind: 'claim', depth: 0, text: 'Second claim with facts.', origin: 'human', updatedAt: '' },
        {
          id: 'f2',
          kind: 'fact',
          depth: 1,
          text: 'Fact belongs strictly to c2, not c1.',
          origin: 'ai_adopted',
          aiSource: {
            originalText: 'Fact belongs strictly to c2, not c1.',
            workbenchKind: 'research',
            adoptedAt: '2026-12-25T00:00:00Z',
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
    expect(stats.unsupportedClaimIds).toEqual(['c1']);

    const md = exportCleanMarkdown('Multi Cite', '', parsed);
    expect(md).toContain('[1] [2]');
    expect(md).not.toContain('[1][2]');
  });
});
