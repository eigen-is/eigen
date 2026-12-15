// A line of the security log reads as one sentence about what happened, with the people it names by name, and the
// row names who did it apart: a member by name, ./eigen and the setup link by what they are, a failure that named no
// account as such.
import { expect, test } from 'bun:test';
import type { Reference } from '@workspace/lib/types/owner';
import { parseReference } from '@workspace/lib/types/owner';
import type { SecurityLogLine } from '@workspace/lib/types/security-log';
import { describeLine, lineActor, lineReferences } from '../../../../components/admin/security-log/describe-line';

function ref(value: string): Reference {
    const parsed = parseReference(value);
    if (!parsed) throw new Error(`${value} is not a reference`);
    return parsed.ref;
}

const ADA = ref('a'.repeat(32));
const BOB = ref('b'.repeat(32));
const TEAM = ref(`team_${'c'.repeat(32)}`);
const NAMES: Record<string, string> = { [ADA]: 'Ada', [BOB]: 'Bob', [TEAM]: 'Support' };
const nameOf = (reference: Reference) => NAMES[reference] ?? reference;
const at = new Date('2032-01-02T10:00:00Z');
const client = { ip: '192.0.2.1', browser: 'Firefox' };

test('a sign-in says how and whether it went through', () => {
    const lines: [SecurityLogLine, string][] = [
        [
            {
                at,
                kind: 'sign-in',
                via: 'web',
                method: 'totp',
                outcome: 'ok',
                who: ADA,
                trustedDevice: true,
                ...client,
            },
            'Signed in with a 2FA code (trusted browser)',
        ],
        [
            { at, kind: 'sign-in', via: 'web', method: 'sso', outcome: 'ok', who: ADA, provider: 'acme', ...client },
            'Signed in with single sign-on (acme)',
        ],
        [
            { at, kind: 'sign-in', via: 'web', method: 'password', outcome: 'code-needed', who: ADA, ...client },
            'Right password, 2FA code pending',
        ],
        [
            { at, kind: 'sign-in', via: 'web', method: 'password', outcome: 'failed', reason: 'x', ...client },
            'Sign-in with a password failed',
        ],
        [
            { at, kind: 'sign-in', via: 'dav', outcome: 'failed', reason: 'app-password-needed', who: ADA, ip: null },
            'Calendar, contacts or file sign-in refused: needs an app password (2FA is on)',
        ],
        [
            { at, kind: 'sign-in', via: 'mail', outcome: 'failed', reason: 'deactivated', who: ADA, ip: null },
            'Mail sign-in refused: the account is deactivated',
        ],
    ];
    for (const [line, sentence] of lines) expect(describeLine(line, nameOf)).toBe(sentence);
});

test("a person's own change and an admin action name the people they touch", () => {
    expect(
        describeLine(
            { at, kind: 'own-change', who: ADA, change: 'password', signedOutOthers: true, ...client },
            nameOf,
        ),
    ).toBe('Changed their password and signed out their other browsers');
    expect(
        describeLine({ at, kind: 'admin', by: ADA, action: 'team.member-added', target: TEAM, member: BOB }, nameOf),
    ).toBe('Added Bob to Support');
    expect(
        describeLine(
            {
                at,
                kind: 'admin',
                by: ADA,
                action: 'user.role-changed',
                target: BOB,
                from: 'member',
                to: 'admin',
                passwordSet: false,
            },
            nameOf,
        ),
    ).toBe('Changed the role of Bob from member to admin');
    expect(
        describeLine(
            {
                at,
                kind: 'admin',
                by: ADA,
                action: 'settings.changed',
                changed: { 'guests.inactivityDays': 7, 'mail.senderName': 'changed' },
            },
            nameOf,
        ),
    ).toBe('Changed server settings: guests.inactivityDays, mail.senderName');
    expect(describeLine({ at, kind: 'admin', by: ADA, action: 'user.deactivated', target: BOB }, nameOf)).toBe(
        'Deactivated Bob',
    );
    expect(describeLine({ at, kind: 'admin', by: ADA, action: 'user.reactivated', target: BOB }, nameOf)).toBe(
        'Reactivated Bob',
    );
});

test("a team address's line says whether the address or only its kind changed, and the kind it has now", () => {
    const sales = 'sales@example.com';
    const copies = { mailbox: false, internalOnly: false };
    const lines: [string | null, string | null, { mailbox?: boolean; internalOnly: boolean }, string][] = [
        [null, sales, { ...copies, mailbox: true }, 'Gave Support the address sales@example.com (team mailbox)'],
        [null, sales, copies, 'Gave Support the address sales@example.com (copy to every member, from anyone)'],
        [
            sales,
            'desk@example.com',
            { mailbox: false, internalOnly: true },
            'Changed the address of Support from sales@example.com to desk@example.com (copy to every member, internal only)',
        ],
        [sales, sales, { ...copies, mailbox: true }, 'Changed the mail of Support: team mailbox'],
        [sales, sales, copies, 'Changed the mail of Support: copy to every member, from anyone'],
        [
            sales,
            sales,
            { mailbox: false, internalOnly: true },
            'Changed the mail of Support: copy to every member, internal only',
        ],
        // Lines from before team mailboxes.
        [sales, sales, { internalOnly: true }, 'Changed the mail of Support: copy to every member, internal only'],
        [
            null,
            sales,
            { internalOnly: false },
            'Gave Support the address sales@example.com (copy to every member, from anyone)',
        ],
        [sales, null, copies, 'Removed the address of Support'],
    ];
    for (const [from, to, kind, sentence] of lines) {
        const line: SecurityLogLine = {
            at,
            kind: 'admin',
            by: ADA,
            action: 'team.address-changed',
            target: TEAM,
            from,
            to,
            ...kind,
        };
        expect(describeLine(line, nameOf)).toBe(sentence);
    }
});

test("a team address's line names the extra addresses it added and removed", () => {
    const sales = 'sales@example.com';
    const base = { at, kind: 'admin', by: ADA, action: 'team.address-changed', target: TEAM } as const;
    const copies = { mailbox: false, internalOnly: false };
    const press = 'press@example.com';
    const contact = 'contact@example.com';
    expect(
        describeLine({ ...base, from: sales, to: sales, ...copies, added: [press], removed: [contact] }, nameOf),
    ).toBe(
        'Changed the mail of Support: copy to every member, from anyone; added press@example.com; removed contact@example.com',
    );
    expect(describeLine({ ...base, from: sales, to: sales, ...copies, removed: [contact, press] }, nameOf)).toBe(
        'Changed the mail of Support: copy to every member, from anyone; removed contact@example.com, press@example.com',
    );
    // The line keeps no earlier kind, so a save that also switched to a mailbox still shows the kind it has now.
    expect(
        describeLine({ ...base, from: sales, to: sales, mailbox: true, internalOnly: false, added: [press] }, nameOf),
    ).toBe('Changed the mail of Support: team mailbox; added press@example.com');
    expect(
        describeLine({ ...base, from: null, to: sales, mailbox: true, internalOnly: false, added: [press] }, nameOf),
    ).toBe('Gave Support the address sales@example.com (team mailbox); added press@example.com');
    expect(describeLine({ ...base, from: sales, to: null, ...copies, removed: [press] }, nameOf)).toBe(
        'Removed the address of Support; removed press@example.com',
    );
});

test('a home action whose archive names no home says what it did without a name', () => {
    expect(
        describeLine({ at, kind: 'admin', by: ADA, action: 'home.archive-deleted', archive: 'odd-name' }, nameOf),
    ).toBe('Deleted the archive odd-name');
    expect(
        describeLine({ at, kind: 'admin', by: ADA, action: 'home.archive-deleted', target: BOB, archive: 'b' }, nameOf),
    ).toBe('Deleted the archive b of Bob');
});

test('a full counter and a boot say what they are', () => {
    expect(describeLine({ at, kind: 'cap-reached', counted: 'mail-failed', cap: 5000 }, nameOf)).toBe(
        'Daily limit of 5,000 lines reached for refused mail sign-ins; no more today',
    );
    expect(describeLine({ at, kind: 'cap-reached', counted: 'web-totp-failed', who: ADA, cap: 500 }, nameOf)).toBe(
        'Daily limit of 500 lines reached for failed sign-ins with a 2FA code; no more today',
    );
    expect(describeLine({ at, kind: 'cap-reached', counted: 'web-password-code-needed', cap: 500 }, nameOf)).toBe(
        'Daily limit of 500 lines reached for sign-ins with a password waiting for a 2FA code; no more today',
    );
    expect(
        describeLine({ at, kind: 'cap-reached', counted: 'web-sso-ok', provider: 'example', cap: 500 }, nameOf),
    ).toBe('Daily limit of 500 lines reached for sign-ins with single sign-on (example); no more today');
    expect(describeLine({ at, kind: 'cap-reached', counted: 'app-password-created', cap: 100 }, nameOf)).toBe(
        'Daily limit of 100 lines reached for new app passwords; no more today',
    );
    expect(describeLine({ at, kind: 'started', version: '0.6.0' }, nameOf)).toBe('Eigen 0.6.0 started');
});

test('the row names who acted, and the people a line names are its references', () => {
    const cli: SecurityLogLine = { at, kind: 'admin', by: 'cli', action: 'user.password-reset', target: BOB };
    expect(lineActor(cli, nameOf)).toBe('./eigen on the server');
    expect(lineActor({ at, kind: 'admin', by: 'setup', action: 'server.setup-link-created' }, nameOf)).toBe(
        'The setup link',
    );
    expect(
        lineActor({ at, kind: 'sign-in', via: 'mail', outcome: 'failed', reason: 'no-account', ip: null }, nameOf),
    ).toBe('An address with no account');
    expect(lineActor({ at, kind: 'started', version: '0.6.0' }, nameOf)).toBe('Server');
    expect(lineReferences(cli)).toEqual([BOB]);
    expect(
        lineReferences({ at, kind: 'admin', by: ADA, action: 'team.member-added', target: TEAM, member: BOB }),
    ).toEqual([ADA, TEAM, BOB]);
});
