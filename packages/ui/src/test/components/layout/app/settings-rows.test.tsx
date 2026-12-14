// A row around a control with no label of its own, such as a picture or a button, is a group a screen reader names by
// the row's label and describes by its hint.
import { expect, test } from 'bun:test';
import { installHappyDom } from '../../../happy-dom';
import { renderInDocument } from '../../../render-in-document';

installHappyDom();

const { SettingRow, SettingsRows } = await import('../../../../components/layout/app/settings-rows');

test("the row's label names its group, and its hint describes it", async () => {
    const { unmount } = await renderInDocument(
        <SettingsRows>
            <SettingRow label="Picture" description="People see it.">
                <button type="button">Change</button>
            </SettingRow>
        </SettingsRows>,
    );
    const group = document.querySelector('button')?.closest('[role="group"]');
    const text = (attribute: string) => document.getElementById(group?.getAttribute(attribute) ?? '')?.textContent;
    expect(text('aria-labelledby')).toBe('Picture');
    expect(text('aria-describedby')).toBe('People see it.');
    await unmount();
});
