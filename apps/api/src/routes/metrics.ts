// GET /metrics: the server's state for a monitor such as Prometheus, which scrapes it every few seconds and sends the
// key in EIGEN_METRICS_TOKEN as a bearer token. Without that key the route is off and answers 404. Its path carries
// no owner id, as it reads the whole server, and it takes no session, as a monitor has none.

import { Elysia } from 'elysia';
import { METRICS_CONTENT_TYPE, renderMetrics, requireMetricsToken } from '../lib/config/metrics';

export const metricsRouter = new Elysia({ name: 'metrics' }).get(
    '/metrics',
    async ({ headers, set }): Promise<string> => {
        requireMetricsToken(headers['authorization']);
        set.headers['Content-Type'] = METRICS_CONTENT_TYPE;
        return renderMetrics();
    },
);
