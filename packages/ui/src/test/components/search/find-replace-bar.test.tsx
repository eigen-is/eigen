import { expect, mock, test } from 'bun:test';
import { installHappyDom } from '../../happy-dom';
import { pressKeyAtFocus } from '../../pointer-press';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const { createElement } = await import('react');
const { FindReplaceBar } = await import('../../../components/search/find-replace-bar');

test.each(['Find', 'Replace'])('in %s only the Enter after a composed word acts', async (placeholder) => {
    const acted = mock(() => {});
    const { container } = await renderInDocument(
        createElement(FindReplaceBar, {
            query: '東京',
            options: { matchCase: false, wholeWord: false, regex: false },
            matchCount: 1,
            activeIndex: 0,
            onQueryChange: () => {},
            onToggleOption: () => {},
            onNext: acted,
            onPrev: () => {},
            onClose: () => {},
            mode: 'replace',
            replacement: '京都',
            preserveCase: false,
            canReplace: true,
            replacedCount: null,
            onReplacementChange: () => {},
            onTogglePreserveCase: () => {},
            onToggleMode: () => {},
            onReplace: acted,
            onReplaceAll: () => {},
        }),
    );
    container.querySelector<HTMLElement>(`input[placeholder="${placeholder}"]`)?.focus();
    await pressKeyAtFocus('Enter', { keyCode: 229 });
    expect(acted).not.toHaveBeenCalled();
    await pressKeyAtFocus('Enter');
    expect(acted).toHaveBeenCalledTimes(1);
});
