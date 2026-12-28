// Admin's Users page: every member's account and how much each stores. It loads both and hands them to the page Guests
// shares, which opens the account the URL's userId names. The usage may come later, or not at all.

import { createFileRoute } from '@tanstack/react-router';
import { useAdminUserList, useAdminUsersUsage } from '@workspace/lib/admin';
import { AdminUsersPage } from '../components/admin/users-page';

type UsersSearch = {
    userId?: string;
};

export const Route = createFileRoute('/_auth/users')({
    component: UsersRoute,
    validateSearch: (search: Record<string, unknown>): UsersSearch => ({
        userId: typeof search.userId === 'string' ? search.userId : undefined,
    }),
});

function UsersRoute() {
    const { userId } = Route.useSearch();
    const { data: users, error } = useAdminUserList();
    const { data: usage } = useAdminUsersUsage();
    return <AdminUsersPage users={users} error={error} userId={userId} usage={usage} />;
}
