// Meet's sign-in page. It leads back to the page that asked for it, such as a call page, or to the start page.

import { createFileRoute } from '@tanstack/react-router';
import { createLoginRouteOptions } from '@workspace/ui/components/layout/pages';

export const Route = createFileRoute('/login')(createLoginRouteOptions('/'));
