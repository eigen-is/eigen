// The lines of the server's security log, one JSON object per line in a file per UTC day, such as a sign-in with its
// outcome or a cap that was reached. The API's writer stores them, and the owner's reading of the log returns them.
// A person is always a reference, never an address someone typed.

import type { Reference } from './owner';

// Where a request came from: the client address as the rate limits read it, and the raw User-Agent.
export type SecurityLogClient = { ip: string; browser: string | null };

export type SignInMethod = 'password' | 'totp' | 'backup-code' | 'sso' | 'guest-code' | 'invite';
export type ProtocolRefusal = 'no-account' | 'wrong-password' | 'wrong-app-password' | 'app-password-needed';

export type SecurityLogSignIn =
    | ({
          kind: 'sign-in';
          via: 'web';
          method: SignInMethod;
          outcome: 'ok';
          who: Reference;
          trustedDevice?: true;
          provider?: string;
      } & SecurityLogClient)
    // The password was right and the account waits for its 2FA code.
    | ({ kind: 'sign-in'; via: 'web'; method: 'password'; outcome: 'code-needed'; who: Reference } & SecurityLogClient)
    // `who` only when the typed address is an account's.
    | ({
          kind: 'sign-in';
          via: 'web';
          method: SignInMethod;
          outcome: 'failed';
          reason: string;
          who?: Reference;
          provider?: string;
      } & SecurityLogClient)
    // `ip` is null for the mail server's own logins, which forward none.
    | {
          kind: 'sign-in';
          via: 'mail' | 'dav';
          outcome: 'failed';
          reason: ProtocolRefusal;
          who?: Reference;
          ip: string | null;
      };

// What a day's counter counts: failed sign-ins on the web or over mail and DAV, refused SSO callbacks, guests' codes
// and 2FA codes, or successful sign-ins.
export type SecurityLogCounted =
    | 'web-failed'
    | 'protocol-failed'
    | 'sso-failed'
    | 'guest-failed'
    | 'second-step-failed'
    | 'web-signed-in';

// Written once when a day's counter is full, naming the account whose lines it counted. One without `who` is a counter
// everyone shares, such as a channel's failures for addresses no account has or one provider's refused callbacks.
export type SecurityLogCapReached = {
    kind: 'cap-reached';
    counted: SecurityLogCounted;
    who?: Reference;
    provider?: string;
    cap: number;
};

// Written at every boot, so a gap in the log reads as a stop or a restore, not as quiet.
export type SecurityLogStarted = { kind: 'started'; version: string };

export type SecurityLogEvent = SecurityLogSignIn | SecurityLogCapReached | SecurityLogStarted;

export type SecurityLogLine = { at: Date } & SecurityLogEvent;
