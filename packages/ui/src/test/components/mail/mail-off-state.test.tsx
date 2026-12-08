// /mail without a mailbox says why: a server without hosted mail says Mail is off, and a server with it tells a member
// whose address is on another domain, such as an SSO member's, that it keeps no mailbox for that address.
import { expect, mock, test } from 'bun:test';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

let mailEnabled = true;
const realPublic = await import('@workspace/lib/public');
mock.module('@workspace/lib/public', () => ({ ...realPublic, useMailEnabled: () => mailEnabled }));

const { createElement } = await import('react');
const { MailOffState } = await import('../../../components/mail/mail-off-state');

test('a server without hosted mail says Mail is off', async () => {
    mailEnabled = false;
    const { container } = await renderInDocument(createElement(MailOffState));
    expect(container.textContent).toContain('Mail is turned off on this server');
});

test('a server with hosted mail says it keeps no mailbox for this address', async () => {
    mailEnabled = true;
    const { container } = await renderInDocument(createElement(MailOffState));
    expect(container.textContent).toContain('This server keeps no mailbox for your address');
    expect(container.textContent).not.toContain('turned off');
});
