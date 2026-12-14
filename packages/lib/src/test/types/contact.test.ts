import { describe, expect, test } from 'bun:test';
import type { Contact } from '../../types/contact';
import { contactAddress, contactFullName, contactPicture, findContactByEmail } from '../../types/contact';
import { drawnAvatar } from '../../types/public';

const grace: Contact = {
    id: 'c1',
    etag: 'e1',
    firstName: 'Grace',
    lastName: 'Hopper',
    email: ['Grace@Example.com', 'gh@navy.mil'],
    phone: [],
};

describe('contact names', () => {
    test('an address finds its contact whatever its case', () => {
        expect(findContactByEmail([grace], 'grace@example.com')).toBe(grace);
        expect(findContactByEmail([grace], 'GH@NAVY.MIL')).toBe(grace);
        expect(findContactByEmail([grace], 'ada@example.com')).toBeUndefined();
    });

    test("the user's own card names no one, not even by another address on it", () => {
        expect(findContactByEmail([{ ...grace, eigenId: 'grace0123456789abcdefghijklmnopq' }], 'gh@navy.mil')).toBe(
            undefined,
        );
    });

    test('the first card with an address names it', () => {
        const other = { ...grace, id: 'c2', firstName: 'Other' };
        expect(findContactByEmail([grace, other], 'gh@navy.mil')).toBe(grace);
        expect(
            findContactByEmail([{ ...grace, eigenId: 'grace0123456789abcdefghijklmnopq' }, other], 'gh@navy.mil'),
        ).toBe(other);
    });

    test('a new list of cards is searched afresh', () => {
        const before = [grace];
        expect(findContactByEmail(before, 'ada@example.com')).toBeUndefined();
        const ada = { ...grace, id: 'c2', firstName: 'Ada', email: ['ada@example.com'] };
        expect(findContactByEmail([...before, ada], 'ada@example.com')).toBe(ada);
        expect(findContactByEmail(before, 'ada@example.com')).toBeUndefined();
    });

    test('a full name leaves out an empty part and the padding of a part', () => {
        expect(contactFullName(grace)).toBe('Grace Hopper');
        expect(contactFullName({ ...grace, lastName: '' })).toBe('Grace');
        expect(contactFullName({ ...grace, firstName: 'Grace ' })).toBe('Grace Hopper');
    });

    test('an address on the mail domain comes first whatever its case', () => {
        expect(contactAddress({ email: ['jan@outside.org', 'Jan@Example.COM'] }, 'example.com')).toBe(
            'Jan@Example.COM',
        );
    });
});

describe("a card's picture", () => {
    const ID = 'grace0123456789abcdefghijklmnopq';

    test.each<[string, Partial<Contact>, string]>([
        ['its photo', { avatar: 'contacts/avatars/abc.webp', eigenId: ID }, 'contacts/avatars/abc.webp'],
        ["the color of the user's id on their own card", { eigenId: ID }, drawnAvatar(ID)],
        [
            'the color of the address mail goes to, in any spelling',
            { email: ['a@b.org', 'GH@Navy.mil'] },
            drawnAvatar('gh@navy.mil'),
        ],
        ['the color of the name without an address', { email: [] }, drawnAvatar('Grace Hopper')],
        ['nothing on an empty card', { email: [], firstName: '', lastName: '' }, ''],
    ])('is %s', (_, card, picture) => {
        expect(contactPicture({ ...grace, ...card }, 'navy.mil')).toBe(picture);
    });
});
