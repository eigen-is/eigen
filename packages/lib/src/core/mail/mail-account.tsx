// The mail account on screen: the Home whose mail it is, a person's own or a team's, with its name and addresses.
// The Mail app provides it from its URL, and every mail hook reads it to know whose mail to ask for. Anywhere else,
// such as in Contacts, the account is the signed-in user's own.

import { useAuth } from '@workspace/lib/auth';
import type { ReactNode } from 'react';
import { createContext, useContext } from 'react';

// A team mailbox's aliases take mail for it too, so the composer may write from them, and an answer leaves them
// out of its recipients as it leaves out the address.
export type MailAccount = { ownerId: string; name: string; address: string; aliases: readonly string[] };

const MailAccountContext = createContext<MailAccount | null>(null);

export function MailAccountProvider({ account, children }: { account: MailAccount; children: ReactNode }) {
    return (
        // Keyed, so a draft's closing save or an undo can never run in the account the user switched to.
        <MailAccountContext.Provider key={account.ownerId} value={account}>
            {children}
        </MailAccountContext.Provider>
    );
}

export function useMailAccount(): MailAccount {
    const { user } = useAuth();
    const account = useContext(MailAccountContext);
    return account ?? { ownerId: user?.id ?? '', name: user?.name ?? '', address: user?.email ?? '', aliases: [] };
}

// The main address first, then the aliases.
export function mailAccountAddresses(account: MailAccount): readonly string[] {
    return [account.address, ...account.aliases];
}
