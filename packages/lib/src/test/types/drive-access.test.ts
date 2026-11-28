import { describe, expect, test } from 'bun:test';
import { isReference } from '../../types/drive-access';
import type { Reference } from '../../types/owner';
import { parseReference } from '../../types/owner';

const ANNA_ID = 'abcdef0123456789ABCDEFghijklmnop';
const TEAM_ID = 'Qk3abcdef0123456789ABCDEFghijklm';

function ref(value: string): Reference {
    const parsed = parseReference(value);
    if (!parsed) throw new Error(`${value} is not a reference`);
    return parsed.ref;
}

const member = { id: ANNA_ID, email: 'anna@acme.com', isGuest: false, teamIds: [TEAM_ID] };
const guest = { id: ANNA_ID, email: 'jan@other.org', isGuest: true, teamIds: [] };

describe('isReference', () => {
    test('a member is their own id, in its own case', () => {
        expect(isReference(ref(ANNA_ID), member)).toBe(true);
        expect(isReference(ref(ANNA_ID.toLowerCase()), member)).toBe(false);
    });

    test('a member never matches an email, their own address included', () => {
        expect(isReference(ref('anna@acme.com'), member)).toBe(false);
    });

    test('a guest matches their address and never a person id, their own account id included', () => {
        expect(isReference(ref('jan@other.org'), guest)).toBe(true);
        expect(isReference(ref(ANNA_ID), guest)).toBe(false);
    });

    test('a team matches through the caller teamIds', () => {
        expect(isReference(ref(`team_${TEAM_ID}`), member)).toBe(true);
        expect(isReference(ref(`team_${TEAM_ID}`), guest)).toBe(false);
    });

    test('an org never matches', () => {
        expect(isReference(ref(`org_${TEAM_ID}`), member)).toBe(false);
    });
});
