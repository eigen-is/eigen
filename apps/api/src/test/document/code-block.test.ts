import { describe, expect, test } from 'bun:test';
import { codeBlockLanguage, codeBlockStyleName, codeTokens } from '../../lib/document/code-block';
import { proseTextLook } from '../../lib/document/looks';
import { lowlight } from '../../lib/document/lowlight';

describe("the style that carries a code block's language", () => {
    test('is named after Code Block', () => {
        expect(codeBlockStyleName('javascript')).toBe('Code Block (javascript)');
    });

    test('reads back as the language, in any case', () => {
        expect(codeBlockLanguage(codeBlockStyleName('javascript'))).toBe('javascript');
        expect(codeBlockLanguage('code block (plaintext)')).toBe('plaintext');
    });

    test('any other style carries no language', () => {
        expect(codeBlockLanguage('Code Block')).toBeUndefined();
        expect(codeBlockLanguage('Code Block ()')).toBeUndefined();
        expect(codeBlockLanguage('HTML Preformatted')).toBeUndefined();
    });
});

test('the tokens are the whole text, each in the look of its own highlight', () => {
    const code = '// note\nconst a = 1;';
    const tokens = codeTokens(lowlight.highlight('javascript', code));
    expect(tokens.map(({ text }) => text).join('')).toBe(code);
    const lookOf = (text: string) => tokens.find((token) => token.text === text)?.look;
    expect(lookOf('// note')).toEqual(proseTextLook('.eigen-prose pre .hljs-comment'));
    expect(lookOf('const')).toEqual(proseTextLook('.eigen-prose pre .hljs-keyword'));
});
