import { describe, expect, test } from 'bun:test';
import { costRatio } from '@workspace/lib/test/cost-ratio';
import { textToHtml } from '../../lib/mail/mail-parser/html';

describe('textToHtml', () => {
    test('encodes the href and the surrounding text', () => {
        expect(textToHtml('A & B: https://example.com/?x=1&y=2 <ok>')).toBe(
            '<p>A &amp; B: <a href="https://example.com/?x=1&amp;y=2">https://example.com/?x=1&amp;y=2</a> &lt;ok&gt;</p>',
        );
    });

    test('a body without links is only encoded', () => {
        expect(textToHtml('Plain "text"\n\nsecond paragraph')).toBe(
            '<p>Plain &quot;text&quot;</p><p>second paragraph</p>',
        );
    });

    test('spaces go at the end of a line and stay within one', () => {
        expect(textToHtml(' one  two \t\r\nthree  \n \nfour ')).toBe('<p>one  two<br/>three</p><p>four</p>');
    });

    test('a long run of spaces within a line costs no more than words do', async () => {
        const read = (run: string) => () => {
            for (let round = 0; round < 12_500; round++) textToHtml(`a${run}b`);
        };

        // About 2 when the run is tried once; about 35 when it is tried again from each space.
        const ratio = await costRatio({ run: read(' '.repeat(400)) }, { run: read('a'.repeat(400)) });
        expect(ratio).toBeLessThan(8);
    });
});
