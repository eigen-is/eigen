import { describe, expect, test } from 'bun:test';
import { formatChatPreview } from '@workspace/lib/chat/format-preview';
import type { Caller } from '@workspace/lib/types/drive-access';
import { formatEmoteForViewer } from '../../lib/chat/commands';
import { testRef } from '../reference-test-helpers';

// Old data and guests name a person by address, which reads as "you" only for the guest with that address.
const alice = testRef('alice@other.org');
const bob = testRef('bob@other.org');
const guest = (email: string): Caller => ({ id: `guest-${email}`, email, isGuest: true, teamIds: [] });
const member = (email: string): Caller => ({ id: `member-${email}`, email, isGuest: false, teamIds: [] });

describe('formatEmoteForViewer', () => {
    test('untargeted emote, third-person viewer sees the author address', async () => {
        expect(await formatEmoteForViewer('$cheer', alice, guest(bob))).toBe(
            'alice@other.org cheers enthusiastically!',
        );
    });

    test('untargeted emote, author sees first-person', async () => {
        expect(await formatEmoteForViewer('$cheer', alice, guest(alice))).toBe('You cheer enthusiastically!');
    });

    test('targeted emote, uninvolved viewer sees both addresses', async () => {
        expect(await formatEmoteForViewer(`$cheer:${bob}`, alice, guest('carol@other.org'))).toBe(
            'alice@other.org cheers at bob@other.org.',
        );
    });

    test('targeted emote, the target sees the author address second-person', async () => {
        expect(await formatEmoteForViewer(`$cheer:${bob}`, alice, guest(bob))).toBe('alice@other.org cheers at you.');
    });

    test('targeted emote, author sees the target address first-person', async () => {
        expect(await formatEmoteForViewer(`$cheer:${bob}`, alice, guest(alice))).toBe('You cheer at bob@other.org.');
    });

    test('a member whose address an old emote names is not its you', async () => {
        expect(await formatEmoteForViewer(`$cheer:${bob}`, alice, member(bob))).toBe(
            'alice@other.org cheers at bob@other.org.',
        );
        expect(await formatEmoteForViewer('$cheer', alice, member(alice))).toBe(
            'alice@other.org cheers enthusiastically!',
        );
    });

    test('custom /me emote prefixes the author address', async () => {
        expect(await formatEmoteForViewer('waves a flag', alice, guest(bob))).toBe('alice@other.org waves a flag');
    });
});

// The activity-preview sibling of formatEmoteForViewer: same emote phrasing, but the
// surrounding row names the actor, so it drops the actor prefix and resolves emails to names.
describe('formatChatPreview', () => {
    const resolveName = (email: string): string | undefined =>
        ({ 'marloes@eigen.is': 'Marloes Robijn', 'bob@eigen.is': 'Bob Jones' })[email];

    test('untargeted emote → actor-stripped third-person sentence', () => {
        expect(formatChatPreview('$dance')).toBe('dances around the room.');
    });

    test('targeted emote resolves the target email to a name', () => {
        expect(formatChatPreview('$dance:marloes@eigen.is', { resolveName })).toBe('dances with Marloes Robijn.');
    });

    test('targeted emote keeps the raw email when no resolver is given', () => {
        expect(formatChatPreview('$dance:marloes@eigen.is')).toBe('dances with marloes@eigen.is.');
    });

    test('viewer is the target → second-person "you"', () => {
        expect(formatChatPreview('$dance:marloes@eigen.is', { resolveName, viewerEmail: 'marloes@eigen.is' })).toBe(
            'dances with you.',
        );
    });

    test('possessive {name} phrasing drops the actor gracefully', () => {
        expect(formatChatPreview('$smirk')).toBe('A sly smirk spreads across their face.');
    });

    test('plain message resolves bare emails to names', () => {
        expect(formatChatPreview('Hi marloes@eigen.is', { resolveName })).toBe('Hi Marloes Robijn');
    });

    test('plain message stays raw without a resolver', () => {
        expect(formatChatPreview('Hi marloes@eigen.is')).toBe('Hi marloes@eigen.is');
    });

    test('mixed text resolves every email occurrence', () => {
        expect(formatChatPreview('ping marloes@eigen.is and bob@eigen.is', { resolveName })).toBe(
            'ping Marloes Robijn and Bob Jones',
        );
    });

    test('custom /me emote (no $) leaves the actor to the row, resolves emails', () => {
        expect(formatChatPreview('waves at bob@eigen.is', { resolveName })).toBe('waves at Bob Jones');
    });

    test('plain message that merely starts with $ is not treated as an emote', () => {
        expect(formatChatPreview('$5 for coffee bob@eigen.is', { resolveName })).toBe('$5 for coffee Bob Jones');
    });
});
