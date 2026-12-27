import { describe, expect, test } from 'bun:test';
import { commentCardIdsIn, readCommentCardIds, writeCommentCardIds } from '../../../docs/eigendoc';

const paragraph = (...content: object[]) => ({ type: 'paragraph', content });

// One comment on a node is stored as its bare id, as every document from before comments could overlap holds it.
test.each<[string, unknown, string[], string | null]>([
    ['one comment', 'card-1', ['card-1'], 'card-1'],
    ['two that overlap', 'card-1 card-2', ['card-1', 'card-2'], 'card-1 card-2'],
    ['none', null, [], null],
    ['an empty text', '', [], null],
    ['spaces alone', '  ', [], null],
    ['stray spaces and an id twice', ' card-1  card-2 card-1 ', ['card-1', 'card-2'], 'card-1 card-2'],
    ['a value that is no text', { id: 'card-1' }, [], null],
])('the cards a node holds, read and written again: %s', (_, stored, ids, written) => {
    expect(readCommentCardIds(stored)).toEqual(ids);
    expect(writeCommentCardIds(readCommentCardIds(stored))).toBe(written);
});

describe('commentCardIdsIn', () => {
    test('finds a card on text by its comment mark and on a node by its commentCardId, at any depth', () => {
        const json = {
            type: 'doc',
            content: [
                paragraph(
                    {
                        type: 'text',
                        text: 'Marked',
                        marks: [{ type: 'bold' }, { type: 'comment', attrs: { cardId: 'c-mark' } }],
                    },
                    { type: 'figure', attrs: { mediaName: 'a.png', commentCardId: 'c-figure' } },
                ),
                paragraph({
                    type: 'textBox',
                    attrs: { commentCardId: 'c-box' },
                    content: [paragraph({ type: 'equation', attrs: { mathml: '', commentCardId: 'c-equation' } })],
                }),
            ],
        };
        expect([...commentCardIdsIn(json)].sort()).toEqual(['c-box', 'c-equation', 'c-figure', 'c-mark']);
    });

    test('finds every card where comments overlap, on text and on a node', () => {
        const json = paragraph(
            {
                type: 'text',
                text: 'Both',
                marks: [
                    { type: 'comment', attrs: { cardId: 'c-word' } },
                    { type: 'comment', attrs: { cardId: 'c-sentence' } },
                ],
            },
            { type: 'figure', attrs: { mediaName: 'a.png', commentCardId: 'c-first c-second' } },
        );
        expect([...commentCardIdsIn(json)].sort()).toEqual(['c-first', 'c-second', 'c-sentence', 'c-word']);
    });

    test('reads every fragment it is given, such as the body and a band', () => {
        const body = { type: 'doc', content: [paragraph({ type: 'chart', attrs: { commentCardId: 'c-chart' } })] };
        const band = { type: 'doc', content: [paragraph({ type: 'figure', attrs: { commentCardId: 'c-band' } })] };
        expect([...commentCardIdsIn([body, band])].sort()).toEqual(['c-band', 'c-chart']);
    });

    test('a node with no card, or a mark of another kind, anchors none', () => {
        const json = {
            type: 'doc',
            content: [
                paragraph(
                    { type: 'figure', attrs: { mediaName: 'a.png', commentCardId: null } },
                    { type: 'text', text: 'Linked', marks: [{ type: 'link', attrs: { href: 'https://example.com' } }] },
                    { type: 'text', text: 'Empty', marks: [{ type: 'comment', attrs: { cardId: '' } }] },
                ),
            ],
        };
        expect([...commentCardIdsIn(json)]).toEqual([]);
    });
});
