// On the condensed rail a sidebar section shows no title, not even its first letter. It keeps the button that stands
// beside the title, and without one it draws no header, so every section starts at the same distance from the one above.
import { expect, test } from 'bun:test';
import { installHappyDom } from '../../../happy-dom';
import { renderInDocument } from '../../../render-in-document';

installHappyDom();

const { SidebarSection } = await import('../../../../components/layout/sidebar/sidebar-section');

const action = <button type="button">+</button>;

test.each([
    ['a wide section shows its title and its button', false, action, ['Labels+', 'Work']],
    ['a wide section without a button shows its title', false, undefined, ['Labels', 'Work']],
    ['a condensed section keeps only its button', true, action, ['+', 'Work']],
    ['a condensed section without a button has no header', true, undefined, ['Work']],
])('%s', async (_what, condensed, button, parts) => {
    const { container } = await renderInDocument(
        <SidebarSection title="Labels" condensed={condensed} action={button}>
            <a href="/work">Work</a>
        </SidebarSection>,
    );
    expect([...(container.firstElementChild?.children ?? [])].map((part) => part.textContent)).toEqual(parts);
});
