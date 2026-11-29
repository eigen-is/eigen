import { describe, expect, test } from 'bun:test';
import { BUILT_IN_EMOTES } from '../../../core/chat/built-in-emotes';
import { emoteSentence, formatChatPreview, peopleInChatPreview } from '../../../core/chat/format-preview';
import type { Reference } from '../../../types/owner';
import { parseReference } from '../../../types/owner';
import { formatMention, mentionsAsText } from '../../../validation';

function ref(value: string): Reference {
    const parsed = parseReference(value);
    if (!parsed) throw new Error(`${value} is not a reference`);
    return parsed.ref;
}

const ALICE = ref('Alice123456789abcdefABCDEFghijkl');
const BOB = ref('Bob0123456789abcdefABCDEFghijklm');
const JAN = ref('jan@other.org');
const names: Record<string, string> = { [ALICE]: 'Alice Test', [BOB]: 'Bob Jones', [JAN]: 'Jan Smit' };
const nameOf = (person: Reference) => names[person];
const is = (person: Reference) => (value: Reference) => value === person;
const nobody = () => false;

describe('emoteSentence', () => {
    test('names the actor and the target as tokens, for a bystander', () => {
        expect(emoteSentence(`$wave:${BOB}`, ALICE, nobody)).toBe(
            `${formatMention(ALICE)} waves at ${formatMention(BOB)}.`,
        );
        expect(emoteSentence('$cheer', ALICE, nobody)).toBe(`${formatMention(ALICE)} cheers enthusiastically!`);
    });

    test('reads "you" for the actor and for the target', () => {
        expect(emoteSentence(`$wave:${BOB}`, ALICE, is(ALICE))).toBe(`You wave at ${formatMention(BOB)}.`);
        expect(emoteSentence(`$wave:${BOB}`, ALICE, is(BOB))).toBe(`${formatMention(ALICE)} waves at you.`);
        expect(emoteSentence('$cheer', ALICE, is(ALICE))).toBe('You cheer enthusiastically!');
    });

    test('an old emote at an address reads you only for the guest with it, and never for a member', () => {
        const old = '$wave:anna@acme.com';
        const guestAnna = (value: Reference) => value === 'anna@acme.com';
        expect(emoteSentence(old, ALICE, guestAnna)).toBe(`${formatMention(ALICE)} waves at you.`);
        expect(emoteSentence(old, ALICE, is(BOB))).toBe(`${formatMention(ALICE)} waves at <@anna@acme.com>.`);
    });

    test('a /me text follows its actor, and an unknown $key does something mysterious', () => {
        expect(emoteSentence(`hands the minutes to ${formatMention(BOB)}`, ALICE, nobody)).toBe(
            `${formatMention(ALICE)} hands the minutes to ${formatMention(BOB)}`,
        );
        expect(emoteSentence('$nosuchemote', ALICE, nobody)).toBe(`${formatMention(ALICE)} does something mysterious.`);
    });

    test('an address holding a replacement pattern such as $& names its guest as written', () => {
        const guest = ref('a$&b@x.co');
        expect(emoteSentence(`$wave:${guest}`, ALICE, nobody)).toBe(
            `${formatMention(ALICE)} waves at ${formatMention(guest)}.`,
        );
        expect(emoteSentence(`$wave:${guest}`, ALICE, is(ALICE))).toBe(`You wave at ${formatMention(guest)}.`);
        expect(emoteSentence('$cheer', guest, nobody)).toBe(`${formatMention(guest)} cheers enthusiastically!`);
    });

    test('an old target that is no reference stays as it was typed', () => {
        expect(emoteSentence('$wave:Anna@Acme.com', ALICE, nobody)).toBe(
            `${formatMention(ALICE)} waves at Anna@Acme.com.`,
        );
    });
});

describe('formatChatPreview', () => {
    test('is the bystander line of the chat, with the actor left to the row and each token named', () => {
        for (const [key, definition] of Object.entries(BUILT_IN_EMOTES)) {
            for (const stored of [`$${key}`, `$${key}:${BOB}`]) {
                const template = stored.includes(':') ? definition.targetedThirdPerson : definition.thirdPerson;
                if (!template?.startsWith('{name} ')) continue;
                const chatLine = mentionsAsText(emoteSentence(stored, ALICE, nobody), nameOf);
                const preview = formatChatPreview(stored, { nameOf });
                expect({ stored, chatLine }).toEqual({ stored, chatLine: `@Alice Test ${preview}` });
            }
        }
    });

    test('an emote at the viewer reads you, and its target by name to everyone else', () => {
        expect(formatChatPreview(`$dance:${BOB}`, { nameOf, viewer: BOB })).toBe('dances with you.');
        expect(formatChatPreview(`$dance:${BOB}`, { nameOf, viewer: ALICE })).toBe('dances with @Bob Jones.');
    });

    test('an old emote at old Anna’s address reads you for no member', () => {
        const member = ref('Anna0123456789abcdefABCDEFghijkl');
        expect(formatChatPreview('$dance:anna@acme.com', { nameOf, viewer: member })).toBe(
            'dances with @anna@acme.com.',
        );
        expect(formatChatPreview('$dance:anna@acme.com', { nameOf, viewer: ref('anna@acme.com') })).toBe(
            'dances with you.',
        );
    });

    test('the possessive phrasing drops the actor gracefully', () => {
        expect(formatChatPreview('$smirk', { nameOf })).toBe('A sly smirk spreads across their face.');
    });

    test('a message names each token, and leaves an address as typed', () => {
        expect(
            formatChatPreview(`ping ${formatMention(BOB)} and ${formatMention(JAN)} at anna@acme.com`, { nameOf }),
        ).toBe('ping @Bob Jones and @Jan Smit at anna@acme.com');
    });

    test('a token whose name has not come yet reads as someone, and a guest as their address', () => {
        const none = () => undefined;
        expect(formatChatPreview(`ping ${formatMention(BOB)} and ${formatMention(JAN)}`, { nameOf: none })).toBe(
            'ping @someone and @jan@other.org',
        );
    });

    test('a message that merely starts with $ is no emote', () => {
        expect(formatChatPreview('$5 for coffee', { nameOf })).toBe('$5 for coffee');
    });

    test('peopleInChatPreview lists the people a preview names, an emote target included', () => {
        expect(peopleInChatPreview(`$dance:${BOB}`)).toEqual([BOB]);
        expect(peopleInChatPreview(`hi ${formatMention(JAN)} and anna@acme.com`)).toEqual([JAN]);
    });
});
