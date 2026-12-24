import { describe, expect, it } from 'vitest';
import {
  computeDocumentStats,
  exportCleanMarkdown,
  extractStyleEdits,
  isMeaningfulStyleEdit,
  parseMarkup,
  type ThinkerMarkupV1,
} from '../src/markup';

describe('Thinker Markup v1', () => {
  it('enforces provenance transitions when human edits AI-adopted blocks', () => {
    const raw = {
      schema: 'thinker-markup/v1',
      blocks: [
        {
          id: 'b1',
          kind: 'hypothesis',
          text: 'Human original claim',
          origin: 'human',
          updatedAt: '2026-12-24T00:00:00Z',
        },
        {
          id: 'b2',
          kind: 'paragraph',
          text: 'My crisp rewritten thesis after digesting AI output.',
          origin: 'ai_adopted', // client forgot to flip origin; server enforces invariant
          aiSource: {
            originalText: 'AI generated verbose boilerplate sentence about the thesis.',
            workbenchKind: 'deduction',
            adoptedAt: '2026-12-24T00:00:00Z',
          },
          updatedAt: '2026-12-24T00:01:00Z',
        },
      ],
    };

    const parsed = parseMarkup(raw);
    expect(parsed.blocks[0].origin).toBe('human');
    expect(parsed.blocks[1].origin).toBe('human_edited_ai');

    const edits = extractStyleEdits(parsed);
    expect(edits).toHaveLength(1);
    expect(edits[0].blockId).toBe('b2');
    expect(edits[0].aiText).toContain('verbose boilerplate');
    expect(edits[0].humanText).toContain('crisp rewritten thesis');
  });

  it('rejects duplicate block ids and invalid schemas', () => {
    expect(() =>
      parseMarkup({
        schema: 'wrong/v1',
        blocks: [],
      }),
    ).toThrow(/schema/i);

    expect(() =>
      parseMarkup({
        schema: 'thinker-markup/v1',
        blocks: [
          { id: 'dup', kind: 'paragraph', text: 'a', origin: 'human', updatedAt: '2026-12-24T00:00:00Z' },
          { id: 'dup', kind: 'paragraph', text: 'b', origin: 'human', updatedAt: '2026-12-24T00:00:00Z' },
        ],
      }),
    ).toThrow(/unique/i);
  });

  it('exports clean Markdown without leaking provenance tags', () => {
    const markup: ThinkerMarkupV1 = {
      schema: 'thinker-markup/v1',
      blocks: [
        {
          id: 'b1',
          kind: 'hypothesis',
          text: 'Core hypothesis',
          origin: 'human',
          updatedAt: '2026-12-24T00:00:00Z',
        },
        {
          id: 'b2',
          kind: 'h2',
          text: 'Evidence',
          origin: 'human',
          updatedAt: '2026-12-24T00:00:00Z',
        },
        {
          id: 'b3',
          kind: 'paragraph',
          text: 'Clean paragraph adopted and rewritten.',
          origin: 'human_edited_ai',
          aiSource: {
            originalText: 'Original AI text',
            workbenchKind: 'research',
            adoptedAt: '2026-12-24T00:00:00Z',
          },
          updatedAt: '2026-12-24T00:00:00Z',
        },
        {
          id: 'b4',
          kind: 'list_item',
          text: 'First point',
          origin: 'human',
          updatedAt: '2026-12-24T00:00:00Z',
        },
        {
          id: 'b5',
          kind: 'list_item',
          text: 'Second point',
          origin: 'human',
          updatedAt: '2026-12-24T00:00:00Z',
        },
      ],
    };

    const md = exportCleanMarkdown('My Essay', 'Short subtitle', markup);
    expect(md).toContain('# My Essay');
    expect(md).toContain('> Short subtitle');
    expect(md).toContain('**Core hypothesis**');
    expect(md).toContain('## Evidence');
    expect(md).toContain('- First point\n- Second point');
    expect(md).not.toContain('ai_adopted');
    expect(md).not.toContain('human_edited_ai');
    expect(md).not.toContain('thinker-markup');
  });

  it('computes provenance percentages and section weights accurately', () => {
    const markup: ThinkerMarkupV1 = {
      schema: 'thinker-markup/v1',
      blocks: [
        { id: 'b1', kind: 'h2', text: 'Part A', origin: 'human', updatedAt: '' },
        { id: 'b2', kind: 'paragraph', text: 'a'.repeat(50), origin: 'human', updatedAt: '' },
        { id: 'b3', kind: 'h2', text: 'Part B', origin: 'human', updatedAt: '' },
        { id: 'b4', kind: 'paragraph', text: 'b'.repeat(50), origin: 'ai_adopted', updatedAt: '' },
      ],
    };
    const stats = computeDocumentStats(markup);
    expect(stats.sections).toHaveLength(2);
    expect(stats.sections[0].heading).toBe('Part A');
    expect(stats.sections[1].heading).toBe('Part B');
    expect(stats.humanPct + stats.aiPct + stats.editedAiPct).toBeGreaterThanOrEqual(99);
    expect(isMeaningfulStyleEdit('Same text here', '  Same   text   here  ')).toBe(false);
  });
});
