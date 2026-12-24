import { expect, test } from 'bun:test';
import { getHTMLFromFragment, getSchema } from '@tiptap/core';
import { getDocExtensions, keepAttributesSound } from '../../../../docs/eigendoc';
import { installHappyDom } from '../../../happy-dom';

// getHTMLFromFragment serializes through `document`.
installHappyDom();

// lowlight is the apps' dependency, not lib's: any highlighter gives the schema its code block.
const schema = getSchema(getDocExtensions({ lowlight: {} }));
keepAttributesSound(schema);

const htmlOf = (language: unknown) => {
    const code = { type: 'codeBlock', attrs: { language }, content: [{ type: 'text', text: 'x' }] };
    return getHTMLFromFragment(schema.nodeFromJSON({ type: 'doc', content: [code] }).content, schema);
};

test.each(['javascript', 'c++', 'objective-c'])('a code block in %s names it in its class', (language) => {
    expect(htmlOf(language)).toBe(`<pre><code class="language-${language}">x</code></pre>`);
});

// A peer can store any JSON, and one of Eigen's own utilities would lay the code over the page.
test.each([['x fixed inset-0 z-50'], ['x\tfixed'], [['x fixed']], [['js']], [5], [''], [null]])(
    'a code block whose stored language is %p draws no class',
    (language) => {
        expect(htmlOf(language)).toBe('<pre><code>x</code></pre>');
    },
);
