// The stored text of the message box: a person is a mention token, and a pill in the box. The module stays free of the
// pill node, so reading a message loads no editor.
import { describe, expect, test } from 'bun:test';
import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { testRef } from '@workspace/lib/test/reference';
import { formatMention } from '@workspace/lib/validation';
import { MentionPill } from '../../../components/chat/mention-pill';
import { docToMessage, MENTION_PILL, messageToDoc } from '../../../components/chat/message-text';

const schema = getSchema([StarterKit, MentionPill]);
const ADA = testRef('ada'.padEnd(32, '0'));
const JAN = testRef('jan@other.org');
const members = [{ ref: ADA, email: 'ada@example.com', displayName: 'Ada Lovelace' }];
const ada = formatMention(ADA);
const roundTrip = (text: string) => docToMessage(schema.nodeFromJSON(messageToDoc(text, members)));

describe('the box opens a stored message', () => {
    test('a token becomes a pill holding its reference, and an address stays text', () => {
        expect(messageToDoc(`hi ${ada}, mail ada@example.com`, members)).toEqual({
            type: 'doc',
            content: [
                {
                    type: 'paragraph',
                    content: [
                        { type: 'text', text: 'hi ' },
                        { type: MENTION_PILL, attrs: { ref: ADA, label: 'Ada Lovelace' } },
                        { type: 'text', text: ', mail ada@example.com' },
                    ],
                },
            ],
        });
    });

    test('a token of someone no longer in the chat is a pill all the same', () => {
        const [paragraph] = messageToDoc(`for ${formatMention(JAN)}`, members).content ?? [];
        expect(paragraph.content?.[1]).toEqual({ type: MENTION_PILL, attrs: { ref: JAN, label: '' } });
    });

    test('the text comes back byte for byte, a token touching text included', () => {
        for (const text of [
            `${ada}s and (${ada}).`,
            `hi${ada}`,
            'anna@acme.com, can you check <b>this</b> &amp;\n\nthat?',
            `<@not-a-reference> ${ada}<@${ADA}`,
        ]) {
            expect(roundTrip(text)).toBe(text);
        }
    });
});

test('the text module reads messages without loading the pill node, and with it TipTap', async () => {
    const source = await Bun.file(new URL('../../../components/chat/message-text.ts', import.meta.url)).text();
    const imported = new Bun.Transpiler({ loader: 'ts' }).scanImports(source).map((entry) => entry.path);
    expect(imported).not.toContain('./mention-pill');
});
