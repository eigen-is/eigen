// The mail domain shows after what is typed, and goes once a whole address with its own @ is typed.
import { afterEach, expect, test } from 'bun:test';
import { installHappyDom } from '../happy-dom';
import { renderInDocument } from '../render-in-document';

installHappyDom();

const { createElement, useState } = await import('react');
const { MailDomainInput } = await import('../../components/mail-domain-input');
const { type } = await import('../form-contract');

let unmount = async () => {};
afterEach(() => unmount());

function Username() {
    const [value, setValue] = useState('');
    return createElement(MailDomainInput, {
        'aria-label': 'Username',
        value,
        onChange: (e: { target: { value: string } }) => setValue(e.target.value),
        mailDomain: 'eigen.is',
    });
}

test('the mail domain shows until a whole address is typed', async () => {
    ({ unmount } = await renderInDocument(createElement(Username)));
    await type('Username', 'jane');
    expect(document.body.textContent).toContain('@eigen.is');
    await type('Username', 'jane@example.com');
    expect(document.body.textContent).not.toContain('@eigen.is');
});
