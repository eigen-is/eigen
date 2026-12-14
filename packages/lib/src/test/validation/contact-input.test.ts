import { expect, test } from 'bun:test';
import { parseContactInput } from '../../validation/contact-input';

test.each([
    ['bob@x.org', { email: 'bob@x.org' }],
    ['  Bob@X.org ', { email: 'bob@x.org' }],
    ['Bob <Bob@X.org>', { email: 'bob@x.org', displayName: 'Bob' }],
    ['Bob < bob@x.org >', { email: 'bob@x.org', displayName: 'Bob' }],
    ['Zoe <zoe@xn--mnchen-3ya.de>', { email: 'zoe@münchen.de', displayName: 'Zoe' }],
    ['<bob@x.org>', { email: 'bob@x.org', displayName: undefined }],
])('%p is %p', (value, contact) => {
    expect(parseContactInput(value)).toEqual(contact);
});

test.each(['', 'bob', 'Bob <bob>', 'Bob <>'])('%p is nobody', (value) => {
    expect(parseContactInput(value)).toBeNull();
});
