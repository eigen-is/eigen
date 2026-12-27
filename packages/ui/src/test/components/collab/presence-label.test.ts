// A peer picks their own name, and docs puts it in the style of what they selected, as a CSS string the stylesheet draws.
// Whatever the name holds, it stays inside that string.

import { expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const { presenceSelection } = await import('../../../components/collab');

test.each([
    ['Ann', 'Ann'],
    ['"; background: url(//evil.test)', '\\"\\;\\ background\\:\\ url\\(\\/\\/evil\\.test\\)'],
    ['back\\', 'back\\\\'],
    ['two\nlines', 'two\\a lines'],
])('the name %j is one CSS string', (name, escaped) => {
    const { style } = presenceSelection({ name, color: '#aa3300' });
    expect(style).toEndWith(`; --peer-name: "${escaped}"`);
});
