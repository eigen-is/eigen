import { describe, expect, test } from 'bun:test';
import type { DrivePath } from '../../types/drive';
import { aclGrants, holdsByName, isReference } from '../../types/drive-access';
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

describe('aclGrants and holdsByName', () => {
    const entry = (id: string, write = false) => ({ id: ref(id), read: true, write });
    const path = (p: Partial<DrivePath>): DrivePath => ({
        id: 'doc',
        name: 'Plan.eigendoc',
        mountId: 'default',
        type: 'doc',
        parentId: 'root',
        ownerId: 'Owner0123456789abcdefABCDEFghijk',
        mimeType: 'application/eigendoc',
        size: 0,
        hash: null,
        thumbnail: null,
        acl: null,
        visibility: 'private',
        visibilityExpiresAt: null,
        endedVisibility: null,
        sharingRestricted: false,
        details: null,
        trashedAt: null,
        createdAt: new Date(0),
        updatedAt: new Date(0),
        ...p,
    });

    test('a member is granted by their id and never by their own address', () => {
        expect(aclGrants([entry(ANNA_ID)], member, 'read')).toBe(true);
        expect(aclGrants([entry('anna@acme.com', true)], member, 'read')).toBe(false);
        expect(holdsByName([path({ acl: [entry('anna@acme.com', true)] })], member, 'write')).toBe(false);
    });

    test('a guest is granted by their address and never by their account id', () => {
        expect(aclGrants([entry('jan@other.org')], guest, 'read')).toBe(true);
        expect(aclGrants([entry(ANNA_ID, true)], guest, 'read')).toBe(false);
    });

    test('an entry grants only the permission it carries, and a team entry its members', () => {
        expect(aclGrants([entry(ANNA_ID)], member, 'write')).toBe(false);
        expect(holdsByName([path({ acl: [entry(`team_${TEAM_ID}`, true)] })], member, 'write')).toBe(true);
    });
});
