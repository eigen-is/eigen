// While Share & send sends, the pressed button spins and keeps the focus, and the other buttons wait.
import { afterEach, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { renderInDocument } from '@workspace/ui/test/render-in-document';

installHappyDom();

const { act, createElement } = await import('react');
const { ShareAndSendDialog } = await import('../../../components/mail/share-and-send-dialog');

let unmount = async () => {};
afterEach(() => unmount());

const button = (label: string) => {
    const found = [...document.querySelectorAll('button')].find((b) => b.lastChild?.textContent === label);
    if (!found) throw new Error(`the dialog drew no ${label} button`);
    return found;
};

test.each(['Share & send', 'Send without access'])(
    '%s alone spins while it sends, and keeps the focus',
    async (label) => {
        const sent: string[] = [];
        const sending = Promise.withResolvers<void>();
        const send = (name: string) => () => {
            sent.push(name);
            return sending.promise;
        };
        ({ unmount } = await renderInDocument(
            createElement(ShareAndSendDialog, {
                open: true,
                onOpenChange: () => {},
                grants: [
                    {
                        id: 'd1',
                        name: 'Plan.pdf',
                        mimeType: 'application/pdf',
                        driveType: 'file',
                        recipients: ['ada@x.nl'],
                    },
                ],
                notes: [],
                onShareAndSend: send('Share & send'),
                onSendWithoutAccess: send('Send without access'),
            }),
        ));
        button(label).focus();
        await act(async () => button(label).click());

        const others = ['Cancel', 'Share & send', 'Send without access'].filter((other) => other !== label);
        expect(button(label).getAttribute('aria-busy')).toBe('true');
        expect(document.activeElement === button(label)).toBe(true);
        for (const other of others) {
            expect(button(other).disabled).toBe(true);
            expect(button(other).getAttribute('aria-busy')).toBeNull();
        }
        expect(sent).toEqual([label]);
        await act(async () => sending.resolve());
    },
);
