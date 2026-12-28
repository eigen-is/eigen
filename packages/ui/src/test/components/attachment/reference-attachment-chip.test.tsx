import { afterAll, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import type { AttachmentReference } from '@workspace/lib/types/drive-reference';
import { installHappyDom } from '../../happy-dom';
import { pressKeyAtFocus } from '../../pointer-press';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const { createElement } = await import('react');
const { ReferenceAttachmentChip } = await import('../../../components/attachment/reference-attachment-chip');

const opened = spyOn(window, 'open').mockImplementation(() => null);
const onRemove = mock(() => {});
beforeEach(() => {
    opened.mockClear();
    onRemove.mockClear();
});
afterAll(() => opened.mockRestore());

const reference: AttachmentReference = {
    type: 'reference',
    ownerId: 'owner-1',
    mountId: 'default',
    id: 'file-1',
    name: 'Plan.pdf',
    driveType: 'file',
    mimeType: 'application/pdf',
};

async function focusIn(selector: string) {
    const { container } = await renderInDocument(createElement(ReferenceAttachmentChip, { reference, onRemove }));
    const target = container.querySelector<HTMLElement>(selector);
    if (!target) throw new Error(`no ${selector}`);
    target.focus();
}

test.each(['Enter', ' '])('the key "%s" on the chip opens the file', async (key) => {
    await focusIn('[role="button"]');
    await pressKeyAtFocus(key);
    expect(opened).toHaveBeenCalledTimes(1);
});

test.each(['Enter', ' '])('the key "%s" on the remove button is the button\'s own', async (key) => {
    await focusIn('[aria-label="Remove Plan.pdf"]');
    await pressKeyAtFocus(key);
    expect(opened).not.toHaveBeenCalled();
});
