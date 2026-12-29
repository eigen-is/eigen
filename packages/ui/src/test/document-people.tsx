// The people of an open document for a component test: accounts the server knows, whose names no peer can change, and a
// layout that takes what the editor hands over, as AppShell's does. Call mockAccounts before the first import of a
// component, since it stands in for the session and the lookup.

import { afterAll, mock } from 'bun:test';
import type { ReactNode } from 'react';
import type { DocumentPeople } from '../components/collab';
import type { PeerState } from './awareness-peers';

// An account id is 32 characters.
export const accountId = (name: string) => name.padEnd(32, '0');
export const MEMBERS = new Map(
    ['anna', 'tom', 'eva', 'max', 'zoe'].map((name) => [accountId(name), `${name} Account`]),
);
export const ME = accountId('me');

export async function mockAccounts(): Promise<void> {
    const auth = { ...(await import('@workspace/lib/auth')) };
    const session = { isAuthenticated: true, isLoading: false, user: { id: ME, name: 'Me' } };
    mock.module('@workspace/lib/auth', () => ({ ...auth, useAuth: () => session }));
    const lookup = { ...(await import('@workspace/lib/public')) };
    mock.module('@workspace/lib/public', () => ({
        ...lookup,
        usePerson: (reference: string | undefined, held?: { name?: string }) => {
            const displayName = reference && MEMBERS.get(reference);
            return displayName
                ? { kind: 'member', displayName, avatarSrc: `/p/avatar/${reference}` }
                : { kind: 'nobody', displayName: held?.name ?? 'Deleted account', avatarSrc: '' };
        },
    }));
    afterAll(() => {
        mock.module('@workspace/lib/auth', () => auth);
        mock.module('@workspace/lib/public', () => lookup);
    });
}

// What a person's tab sends, with the name their client says they have.
export const tabOf = (person: string, fields: PeerState = {}, sentName = person): PeerState => ({
    user: { name: sentName, color: '#112233', userId: accountId(person) },
    ...fields,
});

const { useMemo, useState } = await import('react');
const { LayoutContext, useLayout } = await import('../components/layout/app/layout-context');

export function DocumentLayout({ isMobile = false, children }: { isMobile?: boolean; children: ReactNode }) {
    const layout = useLayout();
    const [documentPeople, setDocumentPeople] = useState<DocumentPeople | null>(null);
    const value = useMemo(
        () => ({ ...layout, isMobile, documentPeople, setDocumentPeople }),
        [layout, isMobile, documentPeople],
    );
    return <LayoutContext.Provider value={value}>{children}</LayoutContext.Provider>;
}
