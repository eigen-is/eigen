import { beforeEach, describe, expect, test } from 'bun:test';
import type { DrivePath } from '@workspace/lib/types/drive';
import {
    composeAccessRequestEmail,
    composeCollaboratorsEmail,
    composeInviteEmail,
    composeOtpEmail,
    composeShareEmail,
} from '../../lib/mailer/mail-composers';
import type { User } from '../../lib/user';
import { restoreEnvAfterEach } from '../env-test-helpers';
import { TEST_ACTOR } from '../mount-test-helpers';

// Links for a recipient depend on which addresses are local, so every test pins the mail domain.
restoreEnvAfterEach(['MAIL_DOMAIN']);
beforeEach(() => {
    process.env['MAIL_DOMAIN'] = 'test.eigen.is';
});

const person = (name: string, email: string): User => ({ ...TEST_ACTOR, name, email });

const PATH: DrivePath = {
    id: 'p1',
    mountId: 'm1',
    ownerId: 'u-owner',
    name: 'Quarterly Plan.eigendoc',
    type: 'doc',
    parentId: null,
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
    createdAt: new Date(0),
    updatedAt: new Date(0),
    trashedAt: null,
};

describe('composeShareEmail', () => {
    test('subject and HTML mention the actor and stripped file name', () => {
        const mail = composeShareEmail(PATH, 'bob@test.eigen.is', person('Alice', 'alice@test.eigen.is'));
        expect(mail.to[0].address).toBe('bob@test.eigen.is');
        expect(mail.subject).toContain('Alice');
        expect(mail.subject).toContain('Quarterly Plan');
        expect(mail.html).toContain('Quarterly Plan');
        expect(mail.html).not.toContain('.eigendoc'); // extension stripped in display
        expect(mail.text).toContain('Alice');
        expect(mail.from?.address).toBe('alice@test.eigen.is');
    });
});

describe('composeAccessRequestEmail', () => {
    test('subject mentions requester and path; body includes optional message', () => {
        const mail = composeAccessRequestEmail(
            PATH,
            person('Owner', 'owner@test.eigen.is'),
            person('Bob', 'bob@test.eigen.is'),
            'I need this for the report',
        );
        expect(mail.to[0].address).toBe('owner@test.eigen.is');
        expect(mail.subject).toContain('Bob');
        expect(mail.subject).toContain('Quarterly Plan');
        expect(mail.html).toContain('I need this for the report');
        expect(mail.from?.address).toBe('bob@test.eigen.is'); // sender = requester
    });

    test('omits message block when message is null', () => {
        const mail = composeAccessRequestEmail(
            PATH,
            person('Owner', 'owner@test.eigen.is'),
            person('Bob', 'bob@test.eigen.is'),
            null,
        );
        expect(mail.html).not.toContain('I need');
        expect(mail.html).toContain('Bob'); // still mentions requester
    });

    test('a requester without a name is sent from their address', () => {
        const mail = composeAccessRequestEmail(
            PATH,
            person('Owner', 'owner@test.eigen.is'),
            person('', 'bob@test.eigen.is'),
            null,
        );
        expect(mail.from?.name).toBe('bob@test.eigen.is');
    });
});

describe('composeCollaboratorsEmail', () => {
    test('embeds user-typed HTML and attaches the path link', () => {
        const mail = composeCollaboratorsEmail(
            PATH,
            null,
            '<p>Hi team</p>',
            person('Alice', 'alice@test.eigen.is'),
            'bob@test.eigen.is',
        );
        expect(mail.to[0].address).toBe('bob@test.eigen.is');
        expect(mail.subject).toBe('Quarterly Plan'); // falls back to doc name when subject is null
        expect(mail.html).toContain('<p>Hi team</p>');
        expect(mail.html).toContain('Quarterly Plan');
        expect(mail.text).toContain('Hi team');
        // Plain-text falls back to the path-derived URL — same as the HTML pill.
        expect(mail.text).toMatch(/\/doc\/u-owner\/m1\/p1/);
        expect(mail.from?.address).toBe('alice@test.eigen.is');
    });

    test('uses custom subject when provided', () => {
        const mail = composeCollaboratorsEmail(
            PATH,
            'Quick review needed',
            '<p>Hi team</p>',
            person('Alice', 'alice@test.eigen.is'),
            'bob@test.eigen.is',
        );
        expect(mail.subject).toBe('Quick review needed');
        expect(mail.html).toContain('Quick review needed');
    });

    test('falls back to doc name for whitespace-only subject', () => {
        const mail = composeCollaboratorsEmail(
            PATH,
            '   ',
            '<p>Hi team</p>',
            person('Alice', 'alice@test.eigen.is'),
            'bob@test.eigen.is',
        );
        expect(mail.subject).toBe('Quarterly Plan');
    });
});

describe('composeOtpEmail', () => {
    test('a guest code, with the domain-bound trailer that pins iOS AutoFill to this site', () => {
        const mail = composeOtpEmail('guest@example.com', '654321', 'Acme', 'acme.example.com');
        expect(mail.subject).toBe('Your guest access code');
        expect(mail.to).toEqual([{ name: '', address: 'guest@example.com' }]);
        expect(mail.text).toStartWith('Use the code below to access your shared documents: 654321\n');
        expect(mail.text).toContain('shared documents');
        expect(mail.text).toContain('only the newest works');
        expect(mail.html).toContain('only the newest works');
        expect(mail.html).toContain('654321');
        expect(mail.text).toContain('@acme.example.com #654321');
        // Branded shell: footer line carries org name
        expect(mail.html).toContain('Acme');
    });

    test('omits domain trailer when running on localhost', () => {
        const mail = composeOtpEmail('a@b.test', '111111', 'Acme', 'localhost');
        expect(mail.text).not.toContain('@localhost');
        expect(mail.text).not.toContain('#111111');
    });
});

describe('composeInviteEmail', () => {
    test('wraps admin-authored body in branded shell; recipient email passed for guest pill links', () => {
        const mail = composeInviteEmail(
            'newuser@example.com',
            "You're invited to Acme",
            '<p>Hi!</p><p><a href="https://acme.example.com/space/signup?token=abc">Create your account</a></p>',
            'Acme',
        );
        expect(mail.subject).toBe("You're invited to Acme");
        expect(mail.to[0].address).toBe('newuser@example.com');
        // Title is HTML-escaped in the shell — apostrophe becomes &#39;
        expect(mail.html).toContain('invited to Acme');
        expect(mail.html).toContain('Create your account');
        expect(mail.html).toContain('Acme'); // footer
        expect(mail.text).toContain('Create your account');
        expect(mail.text).not.toContain('<p>');
    });
});
