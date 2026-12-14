import { describe, expect, test } from 'bun:test';
import type { ReferenceKind } from '../../types/owner';
import { emailReference, orgOwnerId, parseOwnerId, parseReference, referenceOf, teamOwnerId } from '../../types/owner';

const ALNUM_32 = 'abcdef0123456789ABCDEFghijklmnop';

// `parseOwnerId` is silent on invalid input — returns `{type:'invalid', id:''}` rather than
// throwing. Many frontend hooks call it with empty/loading values and rely on that
// fallthrough; consumers detect "invalid" via the `type: 'invalid'` discriminant or the
// preserved `parsed.id === ''` sentinel.
describe('parseOwnerId', () => {
    test('plain 32-char alphanumeric → user', () => {
        expect(parseOwnerId(ALNUM_32)).toEqual({ type: 'user', id: ALNUM_32 });
    });

    // A Home is owned by an id, so an address names no owner, whoever holds it.
    test('an address is no owner id', () => {
        expect(parseOwnerId('Reinder@INFI.nl')).toEqual({ type: 'invalid', id: '' });
        expect(parseOwnerId('reinder@infi.nl')).toEqual({ type: 'invalid', id: '' });
    });

    test('team_<32-alnum> → team', () => {
        expect(parseOwnerId(`team_${ALNUM_32}`)).toEqual({ type: 'team', id: ALNUM_32 });
    });

    test('org_<32-alnum> → org', () => {
        expect(parseOwnerId(`org_${ALNUM_32}`)).toEqual({ type: 'org', id: ALNUM_32 });
    });

    test('external_<email> is no owner id', () => {
        expect(parseOwnerId('external_alice@example.com')).toEqual({ type: 'invalid', id: '' });
    });

    test('invalid input returns type:"invalid", id:"" silently (no throw)', () => {
        expect(parseOwnerId('')).toEqual({ type: 'invalid', id: '' });
        expect(parseOwnerId('abc')).toEqual({ type: 'invalid', id: '' });
        expect(parseOwnerId(`${ALNUM_32}x`)).toEqual({ type: 'invalid', id: '' });
        expect(parseOwnerId('abcdef0123_56789abcdef0123456789')).toEqual({ type: 'invalid', id: '' });
        expect(parseOwnerId('abcdef0123-56789abcdef0123456789')).toEqual({ type: 'invalid', id: '' });
        expect(parseOwnerId('team_abcdef0123_56789abcdef0123')).toEqual({ type: 'invalid', id: '' });
    });

    test('helpers round-trip with parseOwnerId', () => {
        const userId = ALNUM_32;
        expect(parseOwnerId(userId)).toEqual({ type: 'user', id: userId });
        expect(parseOwnerId(teamOwnerId(userId))).toEqual({ type: 'team', id: userId });
        expect(parseOwnerId(orgOwnerId(userId))).toEqual({ type: 'org', id: userId });
    });
});

describe('parseReference', () => {
    // A reference is always the value itself, so an id keeps its case.
    const rows: [string, ReferenceKind | null][] = [
        ['jan@other.org', 'email'],
        ['team_lead@other.org', 'email'],
        ['Jan@other.org', null],
        [' jan@other.org', null],
        ['external_x@y.z', null],
        [`team_${ALNUM_32}`, 'team'],
        [`team_${ALNUM_32.slice(1)}`, null],
        [`team_${ALNUM_32}x`, null],
        [`org_${ALNUM_32}`, 'org'],
        [ALNUM_32, 'person'],
        [ALNUM_32.slice(1), null],
        ['', null],
        ['jan@', null],
    ];
    for (const [value, kind] of rows) {
        test(`${JSON.stringify(value)} → ${kind ?? 'null'}`, () => {
            const parsed: { kind: ReferenceKind; ref: string } | null = parseReference(value);
            expect(parsed).toEqual(kind ? { kind, ref: value } : null);
        });
    }
});

describe('emailReference', () => {
    test('a written address is its reference in lower case, without the space around it', () => {
        expect(emailReference(' Jan@Other.org ')).toBe(parseReference('jan@other.org')?.ref);
    });

    test('every spelling of one domain is one person, and a look-alike is another', () => {
        const zoe = emailReference('zoe@münchen.de');
        expect(zoe).toBe(parseReference('zoe@münchen.de')?.ref);
        for (const spelling of ['zoe@xn--mnchen-3ya.de', 'Zoe@MÜNCHEN.DE', 'zoe@münchen.de.']) {
            expect(emailReference(spelling)).toBe(zoe);
        }
        expect(emailReference('zoe@munchen.de')).not.toBe(zoe);
    });

    test("what is no address is no reference, an id's shape included", () => {
        expect(emailReference('')).toBeUndefined();
        expect(emailReference('a'.repeat(32))).toBeUndefined();
        expect(emailReference('team_lead')).toBeUndefined();
        expect(emailReference('jan@other.org .')).toBeUndefined();
        expect(emailReference('jan@oth\ter.org')).toBeUndefined();
    });
});

describe('referenceOf', () => {
    test('a member is their id, a guest their address', () => {
        const member: string = referenceOf({ id: ALNUM_32, email: 'anna@acme.com', isGuest: false });
        const guest: string = referenceOf({ id: ALNUM_32, email: 'jan@other.org', isGuest: true });
        expect(member).toBe(ALNUM_32);
        expect(guest).toBe('jan@other.org');
    });
});
