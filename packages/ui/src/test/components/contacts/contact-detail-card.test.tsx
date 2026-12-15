// The subtitle under a contact's name shows the job title, with the company when there is one. The card's sections sit
// under small-caps captions, as every detail's body does. An email address links to the composer of the viewer's own
// mailbox, and is text to a visitor, who has none.
import { expect, mock, test } from 'bun:test';
import type { Contact } from '@workspace/lib/types/contact';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const realAuth = await import('@workspace/lib/auth');
const session: { user: { id: string; email: string } | null } = { user: null };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session, useIsGuest: () => false }));
const realContacts = await import('@workspace/lib/contacts');
mock.module('@workspace/lib/contacts', () => ({ ...realContacts, useContacts: () => ({ contacts: [] }) }));

const { createElement } = await import('react');
const { ContactDetailCard } = await import('../../../components/user/contact-detail-card');

const base: Contact = {
    id: 'c1',
    etag: 'e1',
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: ['ada@example.com'],
    phone: [],
};

async function subtitleOf(contact: Contact) {
    const { container, unmount } = await renderInDocument(createElement(ContactDetailCard, { contact, labels: [] }));
    const subtitle = container.querySelector('p.text-muted-foreground')?.textContent ?? null;
    await unmount();
    return subtitle;
}

test('a job title without a company is the subtitle', async () => {
    expect(await subtitleOf({ ...base, jobTitle: 'Engineer' })).toBe('Engineer');
});

test('a job title with a company reads "Job title at Company"', async () => {
    expect(await subtitleOf({ ...base, jobTitle: 'Engineer', company: 'Acme' })).toBe('Engineer at Acme');
});

test('a company without a job title adds no subtitle', async () => {
    expect(await subtitleOf({ ...base, company: 'Acme' })).toBeNull();
});

test('an address a phone saved in xn-- reads with the letters of its domain, and mails to it', async () => {
    session.user = { id: 'u1', email: 'jan@example.org' };
    const contact = { ...base, email: ['zoe@xn--mnchen-3ya.de'] };
    const { container, unmount } = await renderInDocument(createElement(ContactDetailCard, { contact, labels: [] }));
    const link = container.querySelector('a');
    const shown = [link?.textContent, new URL(link?.href ?? '').searchParams.get('to')];
    await unmount();
    session.user = null;
    expect(shown).toEqual(['zoe@münchen.de', 'zoe@münchen.de']);
});

test('each section sits under a caption, as in every detail', async () => {
    const contact = { ...base, address: [{ city: 'London' }], notes: 'Met at the Analytical Society' };
    const { container, unmount } = await renderInDocument(createElement(ContactDetailCard, { contact, labels: [] }));
    const captions = [...container.querySelectorAll('h3')].map((h) => [h.textContent, h.className]);
    await unmount();
    expect(captions).toEqual([
        ['Contact information', 'eigen-section-label mb-2'],
        ['Addresses', 'eigen-section-label mb-2'],
        ['Notes', 'eigen-section-label mb-2'],
    ]);
});

test('a web address in the notes is a link', async () => {
    const contact = { ...base, notes: 'Profile: https://example.com/ada.' };
    const { container, unmount } = await renderInDocument(createElement(ContactDetailCard, { contact, labels: [] }));
    const link = container.querySelector('a[href^="https:"]');
    const shown = [link?.getAttribute('href'), link?.parentElement?.textContent];
    await unmount();
    expect(shown).toEqual(['https://example.com/ada', 'Profile: https://example.com/ada.']);
});

test.each([
    ['a user with a mailbox', { id: 'u1', email: 'jan@example.org' }, '/u1/inbox?mode=compose&to=ada%40example.com'],
    ['a visitor', null, undefined],
])('an email address for %s', async (_viewer, user, composer) => {
    session.user = user;
    const { container, unmount } = await renderInDocument(
        createElement(ContactDetailCard, { contact: base, labels: [] }),
    );
    const href = container.querySelector('a')?.getAttribute('href') ?? undefined;
    const text = container.textContent;
    await unmount();
    session.user = null;
    expect(text).toContain('ada@example.com');
    if (composer) expect(href).toEndWith(composer);
    else expect(href).toBeUndefined();
});
