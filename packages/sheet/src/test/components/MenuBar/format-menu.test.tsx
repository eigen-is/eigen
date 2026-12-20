// Format › Conditional formatting asks the host to open its rules panel, and a host with no panel gets no such row.
import { expect, mock, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { clickRow, menuRows } from '@workspace/ui/test/menu-rows';
import { renderInDocument } from '@workspace/ui/test/render-in-document';
import { stored } from '../../document';

installHappyDom();

const { act, createElement } = await import('react');
const { Workbook } = await import('../../../components/Workbook');
type Hooks = import('../../../state').Hooks;

async function openFormat(hooks: Hooks) {
    const { container } = await renderInDocument(
        createElement(Workbook, { ...stored({ id: 's1', name: 'One' }), hooks }),
    );
    const format = [...container.querySelectorAll('button[aria-haspopup="menu"]')].find(
        (button) => button.textContent === 'Format',
    );
    await act(async () => {
        format?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    });
}

test('Format › Conditional formatting opens the rules of that kind in the host’s panel, and no dialog', async () => {
    const onOpenRules = mock();
    await openFormat({ onOpenRules });
    await clickRow('Conditional formatting');
    expect(onOpenRules.mock.calls).toEqual([['conditionalFormat']]);
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(0);
});

test('a host with no rules panel gets no Conditional formatting row', async () => {
    await openFormat({});
    expect(menuRows().slice(-4)).toEqual(['Borders', 'Merge cells', '—', 'Clear formatting']);
});
