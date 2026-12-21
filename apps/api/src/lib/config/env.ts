// The API's reads of its process environment, such as whether it runs in production, which docker profiles are on
// and the build it runs.

export function isProduction(): boolean {
    return process.env['PRODUCTION'] === '1' || process.env['NODE_ENV'] === 'production';
}

export function isDemo(): boolean {
    return process.env['EIGEN_DEMO'] === '1';
}

// Hosted mailboxes come with the `mail` docker profile; a deployment without it sets MAIL_ENABLED=0 and the apps hide
// Mail. A restore asks it of the .env.production it restores with.
export function isMailEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
    return env['MAIL_ENABLED'] !== '0';
}

// A demo box seeds mailboxes without an MTA: the Mail app stays while sendMail skips.
export function isMailAppEnabled(): boolean {
    return isMailEnabled() || isDemo();
}

// The `edge` docker profile runs the bundled Caddy.
export function isBundledCaddy(): boolean {
    return hasComposeProfile('edge');
}

// The `mail` docker profile runs the bundled Postfix, which asks the API who is behind an address on the mail domain.
export function isBundledMailServer(): boolean {
    return hasComposeProfile('mail');
}

// The `spam` docker profile runs rspamd, which marks spam in the headers of arriving mail and learns from the user's
// reports. Without it nothing writes that mark, so the API ignores a forged one and has nobody to teach.
export function isSpamFilterEnabled(): boolean {
    return hasComposeProfile('spam');
}

// The API reads COMPOSE_PROFILES from .env.production through env_file.
function hasComposeProfile(profile: string): boolean {
    return (process.env['COMPOSE_PROFILES'] ?? '').split(',').includes(profile);
}

// The path the public proxy serves the API under, such as `/eigen`, with no trailing slash. The proxy strips it, so
// only URLs inside a request, such as a WebDAV Destination, still carry it.
export function getApiBasePath(): string {
    const apiHost = process.env['VITE_API_HOST'] ?? '';
    const path = /^https?:\/\//.test(apiHost) ? new URL(apiHost).pathname : apiHost;
    const trimmed = path.replace(/^\/+|\/+$/g, '');
    return trimmed ? `/${trimmed}` : '';
}

// The API's address as a browser reaches it, such as `https://eigen.example.org/eigen`, for an address the API hands
// out.
export function getPublicApiUrl(): string {
    const apiHost = process.env['VITE_API_HOST'] ?? '';
    if (/^https?:\/\//.test(apiHost)) return apiHost.replace(/\/+$/, '');
    return `${publicOrigin()}${getApiBasePath()}`;
}

// A frontend app's address as a browser reaches it, such as `https://eigen.example.org/docs`. Production keeps it
// relative, such as `/docs`, so it resolves against API_URL, the public origin setup writes.
export function getPublicAppUrl(name: string, fallback: string): string {
    const value = process.env[name] || fallback;
    if (/^https?:\/\//.test(value)) return value;
    return `${publicOrigin()}${value.startsWith('/') ? value : `/${value}`}`;
}

// The public origin setup writes; a dev checkout serves the API at port 8000.
function publicOrigin(): string {
    return process.env['API_URL'] || 'http://localhost:8000';
}

// The relay a mail-off install sends through; unset, it sends no email at all.
export function getRelayHost(): string | undefined {
    return process.env['SMTP_RELAY_HOST'] || undefined;
}

// The commit the API image was built from, set by its Dockerfile and by ./eigen for a local build. It is unset in
// `bun run dev`.
export function getBuildCommit(): string | undefined {
    return process.env['EIGEN_COMMIT'] || undefined;
}

// The install's .env.production, which Compose mounts read-only for the server backup. It is unset in `bun run dev`.
export function getEnvFile(): string | undefined {
    return process.env['EIGEN_ENV_FILE'] || undefined;
}

// The comma-separated origins of sign-in providers on a private network. better-auth matches origins exactly and reads
// `*` and `?` as wildcards, so anything but a bare origin would match nothing or too much, silently; it throws instead.
export function getSsoPrivateOrigins(): string[] {
    const entries = (process.env['EIGEN_SSO_PRIVATE_ORIGINS'] ?? '').split(',').map((entry) => entry.trim());
    return entries.filter(Boolean).map((entry) => {
        if (entry.includes('*') || URL.parse(entry)?.origin !== entry) {
            throw new Error(`EIGEN_SSO_PRIVATE_ORIGINS: "${entry}" is not an origin such as https://auth.home.lan`);
        }
        return entry;
    });
}

// The key a monitor sends to read GET /metrics; unset or empty, the route is off.
export function getMetricsToken(): string | undefined {
    return process.env['EIGEN_METRICS_TOKEN'] || undefined;
}

// The key a login system such as authentik sends to the SCIM routes; unset or empty, they are off.
export function getScimToken(): string | undefined {
    return process.env['EIGEN_SCIM_TOKEN'] || undefined;
}

// The media server behind calls, or undefined on a server without one. A demo server has none, since its visitors share
// its accounts. `url` is where the API reaches it, never a browser.
export function getLivekitConfig(): { url: string; key: string; secret: string } | undefined {
    const url = process.env['LIVEKIT_URL'];
    const key = process.env['LIVEKIT_API_KEY'];
    const secret = process.env['LIVEKIT_API_SECRET'];
    return url && key && secret && !isDemo() ? { url, key, secret } : undefined;
}

export function isCallsEnabled(): boolean {
    return getLivekitConfig() !== undefined;
}
