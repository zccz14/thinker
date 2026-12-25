import { describe, expect, it } from 'vitest';
import {
  computeBeforeCaret,
  DocumentHistory,
  isCanvasUndoShortcut,
  reorderBlocks,
  type DocumentHistorySnapshot,
} from '../web/src/lib/history';
import type { ThinkerBlock } from '../web/src/lib/markup';

function makeBlock(
  id: string,
  text: string,
  kind: ThinkerBlock['kind'] = 'fact',
  depth: ThinkerBlock['depth'] = 0,
): ThinkerBlock {
  return {
    id,
    kind,
    depth,
    text,
    origin: 'human',
    updatedAt: '2026-12-25T00:00:00.000Z',
  };
}

function makeSnap(
  blocks: ThinkerBlock[],
  focusBlockId: string | null = blocks[0]?.id ?? null,
  overrides?: Partial<DocumentHistorySnapshot>,
): DocumentHistorySnapshot {
  return {
    title: overrides?.title ?? 'Thinking Note',
    subtitle: overrides?.subtitle ?? '',
    markup: {
      schema: 'thinker-markup/v3',
      blocks,
    },
    focus: overrides?.focus ?? {
      target: 'block',
      blockId: focusBlockId,
      selectionStart: blocks.find((b) => b.id === focusBlockId)?.text.length ?? 0,
      selectionEnd: blocks.find((b) => b.id === focusBlockId)?.text.length ?? 0,
    },
  };
}

describe('DocumentHistory (unified document-level undo/redo)', () => {
  it('undoes and redoes structural actions (block insert, kind change, indent, reorder, delete) with focus restoration', () => {
    const countsLog: Array<{ canUndo: boolean; canRedo: boolean }> = [];
    const history = new DocumentHistory({
      onChange: (c) => countsLog.push({ canUndo: c.canUndo, canRedo: c.canRedo }),
    });

    const b1 = makeBlock('b1', 'First observation', 'fact', 0);
    history.reset(makeSnap([b1], 'b1'));
    expect(history.getCounts()).toEqual({
      canUndo: false,
      canRedo: false,
      pastLength: 0,
      futureLength: 0,
    });

    // 1. Insert new block below (e.g. via Cmd+Enter)
    const b2 = makeBlock('b2', '', 'fact', 0);
    history.commit(
      makeSnap([b1, b2], 'b2', {
        focus: { target: 'block', blockId: 'b2', selectionStart: 0, selectionEnd: 0 },
      }),
      {
        mode: 'discrete',
        beforeFocus: { target: 'block', blockId: 'b1', selectionStart: 17, selectionEnd: 17 },
      },
    );

    // 2. Switch b2 kind to claim + set depth to 1
    const b2Claim = { ...b2, kind: 'claim' as const };
    history.commit(makeSnap([b1, b2Claim], 'b2'), { mode: 'discrete' });

    const b2Indented = { ...b2Claim, depth: 1 as const };
    history.commit(makeSnap([b1, b2Indented], 'b2'), { mode: 'discrete' });

    // 3. Reorder: move b2 above b1
    history.commit(makeSnap([b2Indented, b1], 'b2'), { mode: 'discrete' });

    // 4. Delete b2
    history.commit(makeSnap([b1], 'b1'), {
      mode: 'discrete',
      beforeFocus: { target: 'block', blockId: 'b2', selectionStart: 0, selectionEnd: 0 },
    });

    expect(history.getCounts().pastLength).toBe(5);

    // Undo delete -> b2 returns at index 0 with focus on b2
    const afterUndoDelete = history.undo();
    expect(afterUndoDelete?.markup.blocks.map((b) => b.id)).toEqual(['b2', 'b1']);
    expect(afterUndoDelete?.focus.blockId).toBe('b2');

    // Undo reorder -> [b1, b2Indented]
    const afterUndoMove = history.undo();
    expect(afterUndoMove?.markup.blocks.map((b) => b.id)).toEqual(['b1', 'b2']);
    expect(afterUndoMove?.markup.blocks[1].depth).toBe(1);

    // Undo indent -> depth 0
    const afterUndoIndent = history.undo();
    expect(afterUndoIndent?.markup.blocks[1].depth).toBe(0);
    expect(afterUndoIndent?.markup.blocks[1].kind).toBe('claim');

    // Undo kind switch -> fact
    const afterUndoKind = history.undo();
    expect(afterUndoKind?.markup.blocks[1].kind).toBe('fact');

    // Undo block creation -> b2 gone, focus returns to b1 caret 17
    const afterUndoInsert = history.undo();
    expect(afterUndoInsert?.markup.blocks.map((b) => b.id)).toEqual(['b1']);
    expect(afterUndoInsert?.focus).toEqual({
      target: 'block',
      blockId: 'b1',
      selectionStart: 17,
      selectionEnd: 17,
    });
    expect(history.getCounts().canUndo).toBe(false);
    expect(history.getCounts().canRedo).toBe(true);

    // Redo block creation -> b2 comes back with focus on b2
    const afterRedoInsert = history.redo();
    expect(afterRedoInsert?.markup.blocks.map((b) => b.id)).toEqual(['b1', 'b2']);
    expect(afterRedoInsert?.focus.blockId).toBe('b2');
    expect(countsLog.length).toBeGreaterThan(0);
  });

  it('coalesces rapid typing within window, splits on pause, newline, or bulk paste, and clears redo stack on new edit', () => {
    const history = new DocumentHistory({ coalesceWindowMs: 900 });
    history.reset(makeSnap([makeBlock('b1', '')], 'b1'));

    // Rapid typing "abc" within 900ms -> single undo step
    history.commit(makeSnap([makeBlock('b1', 'a')], 'b1'), {
      mode: 'coalesce',
      coalesceKey: 'block:b1',
      prevText: '',
      nextText: 'a',
      now: 1000,
      beforeFocus: { target: 'block', blockId: 'b1', selectionStart: 0, selectionEnd: 0 },
    });
    history.commit(makeSnap([makeBlock('b1', 'ab')], 'b1'), {
      mode: 'coalesce',
      coalesceKey: 'block:b1',
      prevText: 'a',
      nextText: 'ab',
      now: 1200,
    });
    history.commit(makeSnap([makeBlock('b1', 'abc')], 'b1'), {
      mode: 'coalesce',
      coalesceKey: 'block:b1',
      prevText: 'ab',
      nextText: 'abc',
      now: 1400,
    });
    expect(history.getCounts().pastLength).toBe(1);

    // Pressing Enter inside the block splits into a new undo boundary!
    history.commit(makeSnap([makeBlock('b1', 'abc\n')], 'b1'), {
      mode: 'coalesce',
      coalesceKey: 'block:b1',
      prevText: 'abc',
      nextText: 'abc\n',
      now: 1500,
      beforeFocus: { target: 'block', blockId: 'b1', selectionStart: 3, selectionEnd: 3 },
    });
    // Typing on line 2 coalesces onto that newline step
    history.commit(makeSnap([makeBlock('b1', 'abc\nline2')], 'b1'), {
      mode: 'coalesce',
      coalesceKey: 'block:b1',
      prevText: 'abc\n',
      nextText: 'abc\nline2',
      now: 1650,
    });
    expect(history.getCounts().pastLength).toBe(2);

    // Bulk paste (>= 12 chars) starts a fresh undo point even within 900ms
    history.commit(
      makeSnap([makeBlock('b1', 'abc\nline2 pasted paragraph content')], 'b1'),
      {
        mode: 'coalesce',
        coalesceKey: 'block:b1',
        prevText: 'abc\nline2',
        nextText: 'abc\nline2 pasted paragraph content',
        now: 1700,
      },
    );
    expect(history.getCounts().pastLength).toBe(3);

    // Undo paste -> back to "abc\nline2"
    expect(history.undo()?.markup.blocks[0].text).toBe('abc\nline2');
    // Undo line 2 + newline -> back to "abc"
    expect(history.undo()?.markup.blocks[0].text).toBe('abc');
    expect(history.getCounts().canRedo).toBe(true);

    // New edit after undo clears redo stack
    history.commit(makeSnap([makeBlock('b1', 'abc!')], 'b1'), {
      mode: 'coalesce',
      coalesceKey: 'block:b1',
      prevText: 'abc',
      nextText: 'abc!',
      now: 3000,
    });
    expect(history.getCounts().canRedo).toBe(false);
    expect(history.redo()).toBeNull();
  });

  it('ignores no-op commits, caps history length, and resets cleanly on document switch', () => {
    const history = new DocumentHistory({ maxEntries: 3 });
    const init = makeSnap([makeBlock('b1', 'v0')], 'b1');
    history.reset(init);

    // No-op commit should not push
    expect(history.commit(makeSnap([makeBlock('b1', 'v0')], 'b1'), { mode: 'discrete' })).toBe(
      false,
    );
    expect(history.getCounts().pastLength).toBe(0);

    for (let i = 1; i <= 5; i++) {
      history.commit(makeSnap([makeBlock('b1', `v${i}`)], 'b1'), { mode: 'discrete' });
    }
    expect(history.getCounts().pastLength).toBe(3);
    expect(history.undo()?.markup.blocks[0].text).toBe('v4');
    expect(history.undo()?.markup.blocks[0].text).toBe('v3');
    expect(history.undo()?.markup.blocks[0].text).toBe('v2');
    expect(history.undo()).toBeNull();

    // Document switch resets stacks completely
    history.reset(makeSnap([makeBlock('doc2_b1', 'Doc 2')], 'doc2_b1'));
    expect(history.getCounts()).toEqual({
      canUndo: false,
      canRedo: false,
      pastLength: 0,
      futureLength: 0,
    });
  });

  it('computes before-caret accurately and recognizes platform undo/redo shortcuts', () => {
    expect(computeBeforeCaret('hello', 'hello!', 6)).toBe(5);
    expect(computeBeforeCaret('abcd', 'ab\ncd', 3)).toBe(2);
    expect(computeBeforeCaret('abcd', 'abd', 2)).toBe(3);
    expect(computeBeforeCaret('ab', 'aXYZb', 4)).toBe(1);

    expect(
      isCanvasUndoShortcut({ key: 'z', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }),
    ).toBe('undo');
    expect(
      isCanvasUndoShortcut({ key: 'Z', metaKey: true, ctrlKey: false, shiftKey: true, altKey: false }),
    ).toBe('redo');
    expect(
      isCanvasUndoShortcut({ key: 'z', metaKey: false, ctrlKey: true, shiftKey: false, altKey: false }),
    ).toBe('undo');
    expect(
      isCanvasUndoShortcut({ key: 'y', metaKey: false, ctrlKey: true, shiftKey: false, altKey: false }),
    ).toBe('redo');
    expect(
      isCanvasUndoShortcut({ key: 'y', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }),
    ).toBeNull();
    expect(
      isCanvasUndoShortcut({ key: 'z', metaKey: true, ctrlKey: false, shiftKey: false, altKey: true }),
    ).toBeNull();
  });

  it('reorders blocks immutably for drag-and-drop and undoes/redoes the reorder in one step', () => {
    const b1 = makeBlock('b1', 'One', 'fact', 0);
    const b2 = makeBlock('b2', 'Two', 'claim', 0);
    const b3 = makeBlock('b3', 'Three', 'question', 0);
    const initial = [b1, b2, b3];

    // No-op / out-of-bounds return same reference
    expect(reorderBlocks(initial, 1, 1)).toBe(initial);
    expect(reorderBlocks(initial, -1, 1)).toBe(initial);
    expect(reorderBlocks(initial, 0, 99)).toBe(initial);

    // Drag first to last
    const moved = reorderBlocks(initial, 0, 2);
    expect(moved.map((b) => b.id)).toEqual(['b2', 'b3', 'b1']);
    expect(initial.map((b) => b.id)).toEqual(['b1', 'b2', 'b3']);

    // Commit into DocumentHistory and verify single-step Undo/Redo
    const history = new DocumentHistory();
    history.reset(makeSnap(initial, 'b1'));
    history.commit(makeSnap(moved, 'b1'), {
      mode: 'discrete',
      beforeFocus: { target: 'block', blockId: 'b1', selectionStart: 3, selectionEnd: 3 },
    });
    expect(history.undo()?.markup.blocks.map((b) => b.id)).toEqual(['b1', 'b2', 'b3']);
    expect(history.redo()?.markup.blocks.map((b) => b.id)).toEqual(['b2', 'b3', 'b1']);
  });
});
