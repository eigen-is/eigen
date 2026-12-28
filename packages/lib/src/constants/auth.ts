// What the sign-in and account forms and the server's sign-in rules share, such as the longest name a person may have,
// the length of a sign-in code, and the code of a refusal the apps act on.

// better-auth's provider id for a password login; every other login is a sign-in provider's.
export const CREDENTIAL_PROVIDER_ID = 'credential';

// A person's name on their account.
export const MEMBER_NAME_MAX_LENGTH = 100;
export const APP_PASSWORD_NAME_MAX_LENGTH = 32;

// The code of the 403 every request gets from a session that must set up the 2FA this server requires.
export const TWO_FACTOR_SETUP_REQUIRED = 'TWO_FACTOR_SETUP_REQUIRED';

// The digits of a code from an authenticator app.
export const SIGN_IN_CODE_LENGTH = 6;

// The letters of the code a guest gets by email.
export const GUEST_CODE_LENGTH = 6;
