// The Admin app's /login route, built as every app's is, without the way in through a company account: only admins
// use Admin, and an admin always signs in with a password.

import { createFileRoute } from '@tanstack/react-router';
import { createLoginRouteOptions } from '@workspace/ui/components/layout/pages';

export const Route = createFileRoute('/login')(createLoginRouteOptions('/users', { sso: false }));
