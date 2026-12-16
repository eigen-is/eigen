// Every mail hook asks for the account on screen, such as a team's, and outside the Mail app for the signed-in
// user's own. A subtree that reads the account never lives on into another one, so nothing typed or undone in one
// account can reach the next. An import of a mail's part lands in the account that holds the part.
import { beforeEach, describe, expect, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderHook } from '../../render-hook';
import { installTransferHarness, OWNER } from '../../transfer-harness';

installTransferHarness();

const { act, createElement, useState } = await import('react');
const { createRoot } = await import('react-dom/client');
const mail = await import('../../../core/mail');
const { MailAccountProvider, useMailAccount } = mail;

const SALES = { ownerId: 'team_sales', name: 'Sales', address: 'sales@example.com', aliases: [] };
const SUPPORT = { ownerId: 'team_support', name: 'Support', address: 'support@example.com', aliases: [] };

// Each request's path after the API's host.
const asked: string[] = [];
beforeEach(() => {
    asked.length = 0;
    globalThis.fetch = Object.assign(
        async (input: string | URL | Request) => {
            const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
            asked.push(path);
            return Response.json(path.endsWith('/mailboxes') ? [] : { failed: [], emails: [], nextCursor: null });
        },
        { preconnect: () => {} },
    );
});

const draft = { subject: 'Hello' };
const source = { sourceOwnerId: 'u2', sourceMountId: 'm1', sourcePathId: 'p1' };
const part = { ownerId: 'u2', messageId: 'm1', index: 0 };
const subject = { mail: part, part: { filename: 'a.txt', contentType: 'text/plain', size: 1 } };

// One call of every hook that reads or changes an account's mail.
const CALLS: Record<string, () => () => unknown> = {
    useEmails: () => {
        mail.useEmails('inbox');
        return () => {};
    },
    useEmail: () => {
        mail.useEmail('m1');
        return () => {};
    },
    useMailboxes: () => {
        mail.useMailboxes();
        return () => {};
    },
    useEmailById: () => {
        const read = mail.useEmailById();
        return () => read('m1');
    },
    useMoveEmails: () => {
        const { mutateAsync } = mail.useMoveEmails();
        return () => mutateAsync({ ids: ['m1'], mailbox: 'Archive' });
    },
    useDeleteEmails: () => {
        const { mutateAsync } = mail.useDeleteEmails();
        return () => mutateAsync({ ids: ['m1'] });
    },
    useSetEmailFlags: () => {
        const { mutateAsync } = mail.useSetEmailFlags();
        return () => mutateAsync({ ids: ['m1'], read: true });
    },
    useUpdateDraft: () => {
        const { mutateAsync } = mail.useUpdateDraft();
        return () => mutateAsync({ draft });
    },
    useSendDraft: () => {
        const { mutateAsync } = mail.useSendDraft();
        return () => mutateAsync({ draft });
    },
    useUploadDraftAttachment: () => {
        const { mutateAsync } = mail.useUploadDraftAttachment();
        return () => mutateAsync(new File(['x'], 'a.txt'));
    },
    useAttachFromDrive: () => {
        const { mutateAsync } = mail.useAttachFromDrive();
        return () => mutateAsync(source);
    },
    useAttachMailPart: () => {
        const { mutateAsync } = mail.useAttachMailPart();
        return () => mutateAsync(subject);
    },
    useImportMail: () => {
        const { mutateAsync } = mail.useImportMail();
        return () => mutateAsync({ source: { drive: source } });
    },
};

async function pathsOf(use: () => () => unknown, wrap?: (children: ReactNode) => ReactNode): Promise<string[]> {
    const { latest, unmount } = await renderHook(use, new QueryClient(), wrap);
    await act(async () => {
        await latest();
    });
    await unmount();
    return asked.filter((path) => !path.includes('/attachment/0/'));
}

describe.each(Object.entries(CALLS))('%s', (_name, use) => {
    test("asks for the account's owner id", async () => {
        const paths = await pathsOf(use, (children) =>
            createElement(MailAccountProvider, { account: SALES, children }),
        );
        expect(paths.length).toBeGreaterThan(0);
        for (const path of paths) expect(path).toStartWith(`/mail/${SALES.ownerId}/`);
    });

    test('asks for the own mailbox outside a provider', async () => {
        const paths = await pathsOf(use);
        expect(paths.length).toBeGreaterThan(0);
        for (const path of paths) expect(path).toStartWith(`/mail/${OWNER}/`);
    });
});

// The quick look sits outside the Mail app's account, so a part names the account itself.
test("an import of a mail's part lands in the account that holds the part", async () => {
    const { latest, unmount } = await renderHook(() => mail.useImportMail(), new QueryClient());
    await act(async () => {
        await latest.mutateAsync({ source: { drive: source }, ownerId: SALES.ownerId });
    });
    await unmount();
    expect(asked).toEqual([`/mail/${SALES.ownerId}/import-from-drive`]);
});

test("a save to Drive reads the part from the account that holds it, and writes into the person's drive", async () => {
    const { latest, unmount } = await renderHook(() => mail.useSaveMailAttachmentsToDrive(), new QueryClient());
    await act(async () => {
        await latest.mutateAsync({
            ownerId: SALES.ownerId,
            messageId: 'm1',
            indexes: [0],
            targetOwnerId: OWNER,
            targetMountId: 'default',
            targetParentId: 'root',
        });
    });
    await unmount();
    expect(asked).toEqual([`/mail/${SALES.ownerId}/message/m1/attachments/save-to-drive`]);
});

test('another account mounts everything that reads the account anew', async () => {
    const seen: string[] = [];
    // The account the part was mounted with, beside the one it reads now.
    function Reader() {
        const { ownerId } = useMailAccount();
        const [mountedWith] = useState(ownerId);
        seen.push(`${mountedWith} ${ownerId}`);
        return null;
    }
    const root = createRoot(document.createElement('div'));
    for (const account of [SALES, SUPPORT]) {
        await act(async () => {
            root.render(createElement(MailAccountProvider, { account, children: createElement(Reader) }));
        });
    }
    await act(async () => root.unmount());
    expect(new Set(seen)).toEqual(new Set(['team_sales team_sales', 'team_support team_support']));
});
