// Contacts' root route: the app shell around every Contacts page. Anyone signed in gets the Contacts sidebar,
// and a signed-out visitor only the shell. Contacts dropped on a label in the sidebar get that label here, in
// one request.

import { createRootRouteWithContext, Outlet } from '@tanstack/react-router';
import { useAuth } from '@workspace/lib/auth';
import { useSetContactLabel } from '@workspace/lib/contacts';
import type { RouterAppContext } from '@workspace/lib/types/auth';
import { AppShell } from '@workspace/ui/components/layout/app';
import { ContactsSidebar } from '../components/contacts/contacts-sidebar';

function ContactsRoot() {
    const { user } = useAuth();
    const setContactLabel = useSetContactLabel();

    const handleAssignLabelByDrop = (contactIds: string[], labelId: string) =>
        setContactLabel.mutate({ ids: contactIds, labelId, labeled: true });

    return (
        <AppShell
            appName="contacts"
            rootRoute={Route}
            sidebar={
                user
                    ? ({ condensed }) => (
                          <ContactsSidebar condensed={condensed} onAssignLabel={handleAssignLabelByDrop} />
                      )
                    : undefined
            }
        >
            <Outlet />
        </AppShell>
    );
}

export const Route = createRootRouteWithContext<RouterAppContext>()({
    component: ContactsRoot,
});
