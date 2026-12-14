// Mail's sign-in page. Someone already signed in goes back to the page that asked for it, or to the start page.

import { createFileRoute } from '@tanstack/react-router';
import { createLoginRouteOptions } from '@workspace/ui/components/layout/pages';

export const Route = createFileRoute('/login')(createLoginRouteOptions());
