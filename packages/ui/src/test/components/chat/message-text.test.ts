// The serializer runs on every keystroke, so a message of many pills, up to the post route's length limit, must cost
// about what the same pills cost spread over small messages. A cost is bounded by a ratio of two runs in one process.
import { expect, test } from 'bun:test';
import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { costRatio } from '@workspace/lib/test/cost-ratio';
import { MentionPill } from '../../../components/chat/mention-pill';
import { docToMessage, messageToDoc } from '../../../components/chat/message-text';

const schema = getSchema([StarterKit, MentionPill]);
const members = [{ email: 'ada@example.com', displayName: 'Ada Lovelace' }];
const docOf = (pills: number) =>
    schema.nodeFromJSON(messageToDoc(Array(pills).fill('ada@example.com').join(' '), members));

test('a message of many pills costs no more per pill than a short one', async () => {
    const big = docOf(3000);
    const small = docOf(150);
    expect(docToMessage(big)).toBe(Array(3000).fill('ada@example.com').join(' '));
    // Enough rounds that the baseline reads well over the 10 ms costRatio needs. A whole-message scan per pill reads 17.
    const rounds = 64;
    const ratio = await costRatio(
        {
            run: () => {
                for (let round = 0; round < rounds; round++) docToMessage(big);
            },
        },
        {
            run: () => {
                for (let round = 0; round < rounds * 20; round++) docToMessage(small);
            },
        },
    );
    expect(ratio).toBeLessThan(4);
});
