// The loose check takes any address with a dot in its domain, the DNS root's dot at the end too, since stored references
// read through it. The entry check refuses that last dot, with spaces around it or not, and takes the rest.
import { expect, test } from 'bun:test';
import { validateEmailAddress, validateEnteredEmailAddress } from '../../validation/email';

test.each(['jan@acme.com', ' Jan@Acme.COM ', 'jan@login.acme.co.uk'])('%p is an address both checks take', (value) => {
    expect(validateEmailAddress(value)).toBe(true);
    expect(validateEnteredEmailAddress(value)).toBe(true);
});

test.each(['jan@acme.com.', ' jan@acme.com. '])('%p passes the loose check and not the entry check', (value) => {
    expect(validateEmailAddress(value)).toBe(true);
    expect(validateEnteredEmailAddress(value)).toBe(false);
});

test.each(['', 'jan', 'jan@localhost', 'jan@acme'])('%p is no address to either check', (value) => {
    expect(validateEmailAddress(value)).toBe(false);
    expect(validateEnteredEmailAddress(value)).toBe(false);
});
