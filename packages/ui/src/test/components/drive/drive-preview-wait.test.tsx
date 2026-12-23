// The preview in Drive's details that the server has to build, such as a document's or a .vcf's, is asked for only once
// the item's own answer is there. The row shows before that answer, so an arrow key held down a list draws many rows it
// only passes, and each would take a turn of the one transform child.
import { afterAll, expect, mock, test } from 'bun:test';
import { DRIVE_MIME_DOC, DRIVE_TYPE_DOC } from '@workspace/lib/types/drive';
import { drivePath } from '../../drive-path';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

let isAnswered = false;
const asked: string[] = [];
const preview = (name: string) => () => {
    asked.push(name);
    return { data: undefined, isLoading: true };
};
const realPublic = { ...(await import('@workspace/lib/public')) };
mock.module('@workspace/lib/public', () => ({ ...realPublic, usePerson: () => ({ displayName: 'Alice Example' }) }));
const realDrive = { ...(await import('@workspace/lib/drive')) };
mock.module('@workspace/lib/drive', () => ({
    ...realDrive,
    usePathInfo: () => ({ isSuccess: isAnswered }),
    useTextPreview: preview('text'),
    useVCardPreview: preview('vcard'),
    useEmlPreview: preview('eml'),
    useIcsPreview: preview('ics'),
}));
afterAll(() => {
    mock.module('@workspace/lib/public', () => realPublic);
    mock.module('@workspace/lib/drive', () => realDrive);
});

const { DrivePreview } = await import('../../../components/drive/drive-preview');

async function askedFor(path: Parameters<typeof drivePath>[0], answered: boolean): Promise<string[]> {
    isAnswered = answered;
    asked.length = 0;
    await renderInDocument(<DrivePreview path={drivePath(path)} />);
    return [...new Set(asked)];
}

test.each([
    ['text', { name: 'Plan.eigendoc', type: DRIVE_TYPE_DOC, mimeType: DRIVE_MIME_DOC }],
    ['vcard', { name: 'team.vcf', mimeType: 'text/vcard' }],
    ['eml', { name: 'mail.eml', mimeType: 'message/rfc822' }],
    ['ics', { name: 'feed.ics', mimeType: 'text/calendar' }],
])("a %s preview is asked for after the item's answer, not before", async (kind, path) => {
    expect(await askedFor(path, false)).toEqual([]);
    expect(await askedFor(path, true)).toEqual([kind]);
});

test("a file the server builds nothing for shows its icon before the item's answer", async () => {
    await askedFor({ name: 'paper.pdf', mimeType: 'application/pdf' }, false);
    expect(document.querySelector('.absolute > svg') === null).toBe(false);
});
