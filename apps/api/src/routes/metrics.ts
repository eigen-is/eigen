// GET /metrics: the server's state for a monitor such as Prometheus, which scrapes it every few seconds and sends the
// key in EIGEN_METRICS_TOKEN as a bearer token. Its path carries no owner id, as it reads the whole server, and it
// takes no session, as a monitor has none.

import { Elysia } from 'elysia';
import { requireBearerToken } from '../lib/auth/access';
import { getMetricsToken } from '../lib/config/env';
import { renderMetrics } from '../lib/config/metrics';

export const metricsRouter = new Elysia({ name: 'metrics' }).get(
    '/metrics',
    async ({ headers, set }): Promise<string> => {
        requireBearerToken(headers['authorization'], getMetricsToken());
        set.headers['Content-Type'] = 'text/plain; version=0.0.4; charset=utf-8';
        return renderMetrics();
    },
);
