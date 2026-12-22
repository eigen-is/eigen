// The reasons the server refuses a person someone adds, such as a share with an address no account holds yet. The
// server throws these words, after the address where the reason is about one, since a save can add several people. The
// Share dialog shows a refusal under its people field only when it ends in one of them, so any other failure, a 400
// included, stays a toast.

import { FIELD_MESSAGES } from './field-messages';

export const PERSON_REFUSALS = {
    // These five follow the address.
    noAccountYet: 'has no account yet. Ask an admin to create one, or share with a team.',
    noAccountYetGuest: 'has no account yet. Ask an admin to create one.',
    roleAddress: "is reserved for mail and can't be shared with.",
    teamAddress: "is a team's address. Pick the team or its members instead.",
    teamAddressGuest: "is a team's address. Invite its members instead.",
    invalidAddress: FIELD_MESSAGES.invalidEmail,
    notAllowedHere: "This can't be added here",
    noAccount: 'No account with this id',
    noTeam: 'No team with this id',
    alreadyHasAccess: 'This person already has access',
    notTheirAddress: 'This person no longer has this address',
    calendarOutside: "A calendar can't be shared outside this server. Share it with a colleague or a team.",
} as const;

export function isPersonRefusal(message: string): boolean {
    return Object.values(PERSON_REFUSALS).some((reason) => message.endsWith(reason));
}
