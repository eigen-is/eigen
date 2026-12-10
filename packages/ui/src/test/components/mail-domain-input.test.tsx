// The mail domain shows after what is typed, and not at all when none is given.
import { afterEach, expect, test } from 'bun:test';
import { installHappyDom } from '../happy-dom';
import { renderInDocument } from '../render-in-document';

installHappyDom();

const { createElement, useState } = await import('react');
const { MailDomainInput } = await import('../../components/mail-domain-input');
const { type } = await import('../form-contract');

let unmount = async () => {};
afterEach(() => unmount());

function Username({ mailDomain }: { mailDomain?: string | null }) {
    const [value, setValue] = useState('');
    return createElement(MailDomainInput, {
        'aria-label': 'Username',
        value,
        onChange: (e: { target: { value: string } }) => setValue(e.target.value),
        mailDomain,
    });
}

test('the mail domain stays beside whatever is typed, even with an @ in it', async () => {
    ({ unmount } = await renderInDocument(createElement(Username, { mailDomain: 'eigen.is' })));
    await type('Username', 'jane');
    expect(document.body.textContent).toContain('@eigen.is');
    await type('Username', 'jane@example.com');
    expect(document.body.textContent).toContain('@eigen.is');
});

test('with no mail domain nothing is drawn beside the field', async () => {
    ({ unmount } = await renderInDocument(createElement(Username, { mailDomain: null })));
    await type('Username', 'jane');
    expect(document.body.textContent).not.toContain('@');
});
