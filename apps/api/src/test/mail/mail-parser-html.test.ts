import { describe, expect, test } from 'bun:test';
import { costRatio } from '@workspace/lib/test/cost-ratio';
import { textToHtml } from '../../lib/mail/mail-parser/html';

describe('textToHtml', () => {
    test('the text is encoded, and an address in it stays text for the browser to link', () => {
        expect(textToHtml('A & B: https://example.com/?x=1&y=2 <ok>')).toBe(
            '<p>A &amp; B: https://example.com/?x=1&amp;y=2 &lt;ok&gt;</p>',
        );
        expect(textToHtml('Plain "text"\n\nsecond paragraph')).toBe(
            '<p>Plain &quot;text&quot;</p><p>second paragraph</p>',
        );
    });

    test('spaces go at the end of a line and stay within one', () => {
        expect(textToHtml(' one  two \t\r\nthree  \n \nfour ')).toBe('<p>one  two<br/>three</p><p>four</p>');
    });

    test('a long run of spaces within a line costs no more than words do', async () => {
        const read = (run: string) => () => {
            for (let round = 0; round < 30_000; round++) textToHtml(`a${run}b`);
        };

        // About 1.3 when the run is tried once; about 110 when it is tried again from each space.
        const ratio = await costRatio({ run: read(' '.repeat(400)) }, { run: read('a '.repeat(200)) });
        expect(ratio).toBeLessThan(12);
    });
});
