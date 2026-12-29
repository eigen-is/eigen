// Admin's Guests page: the accounts of people who signed in with a code, such as someone a file was shared with. It
// loads the rows and hands them to the page Users shares, which opens the account the URL's userId names.

import { createFileRoute } from '@tanstack/react-router';
import { useAdminGuests } from '@workspace/lib/admin';
import { AdminUsersPage } from '../components/admin/users-page';

type GuestsSearch = { userId?: string };

export const Route = createFileRoute('/_auth/guests')({
    component: GuestsRoute,
    validateSearch: (search: Record<string, unknown>): GuestsSearch => ({
        userId: typeof search.userId === 'string' ? search.userId : undefined,
    }),
});

function GuestsRoute() {
    const { userId } = Route.useSearch();
    const { data: guests, error } = useAdminGuests();
    return <AdminUsersPage users={guests} error={error} userId={userId} guests />;
}
