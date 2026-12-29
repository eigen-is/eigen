// The security headers every app's HTML carries as <meta> tags: the Content-Security-Policy and the referrer policy.
// The shared Vite config injects them, with the inline theme script, into each app shell in dev and in a build, so every
// way to deploy Eigen inherits one policy. The index app's prerender pins the scripts it adds to a finished page.

import { createHash } from 'node:crypto';
import { THEME_COPY_KEY } from './packages/lib/src/constants/theme.ts';

// Sets the theme before the first paint: the copy useTheme keeps, or without one the computer's setting.
export const THEME_FLASH_SCRIPT = `try{var t=localStorage.getItem(${JSON.stringify(THEME_COPY_KEY)});var d=t==="dark"||(t!=="light"&&matchMedia("(prefers-color-scheme:dark)").matches);if(d)document.documentElement.classList.add("dark")}catch{}`;

export function themeScriptCspSource(): string {
    return `'sha256-${createHash('sha256').update(THEME_FLASH_SCRIPT).digest('base64')}'`;
}

type SecurityPolicyOptions = {
    // In dev each app has an origin of its own and the API another; in production they share one.
    dev: boolean;
    // The client's VITE_API_HOST. Absolute in dev, relative ("/eigen") or empty in prod.
    apiHost: string;
};

export function buildContentSecurityPolicy({ dev, apiHost }: SecurityPolicyOptions): string {
    // Vite's dev scripts are inline and unknown up front, so dev allows inline. It names no hash, since a browser
    // ignores 'unsafe-inline' beside one.
    const script = dev ? "'self' 'unsafe-inline'" : `'self' ${themeScriptCspSource()}`;
    // A mail's body loads its remote images over https:, and generated thumbnails and avatars are data: or blob:.
    const img = ["'self'", 'data:', 'blob:', 'https:'];
    const media = ["'self'", 'blob:', 'data:'];
    // Preview iframes.
    const frame = ["'self'", 'blob:'];
    // Vite in dev and some UI libraries in production add <style> tags at runtime.
    const style = ["'self'", "'unsafe-inline'"];
    // xhr, SSE and the ws collab socket. All same-origin in prod ('self' covers ws to the same origin).
    const connect = ["'self'"];
    // The form a zip download submits.
    const form = ["'self'"];

    if (dev && /^https?:\/\//.test(apiHost)) {
        const { origin } = new URL(apiHost);
        connect.push(origin, origin.replace(/^http/, 'ws'));
        frame.push(origin);
        img.push(origin);
        // The server's look.
        style.push(origin);
        media.push(origin);
        form.push(origin);
    }

    return [
        "default-src 'self'",
        `script-src ${script}`,
        `style-src ${style.join(' ')}`,
        `img-src ${img.join(' ')}`,
        `media-src ${media.join(' ')}`,
        "font-src 'self' data:",
        `connect-src ${connect.join(' ')}`,
        `frame-src ${frame.join(' ')}`,
        "worker-src 'self' blob:",
        "object-src 'none'",
        "base-uri 'self'",
        `form-action ${form.join(' ')}`,
    ].join('; ');
}

// The policy has no frame-ancestors, which a browser ignores in a <meta>: the proxy's X-Frame-Options covers it.
export function buildSecurityMetaTags(options: SecurityPolicyOptions): string {
    const csp = buildContentSecurityPolicy(options);
    return `<meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="referrer" content="strict-origin-when-cross-origin">`;
}

// script-src governs no data block, such as JSON, so only a script with no type or a JavaScript one counts.
const INLINE_SCRIPT = /<script(?![^>]*\ssrc=)([^>]*)>([\s\S]*?)<\/script>/g;
const NON_JS_TYPE = /\stype=["'](?!(?:module|text\/javascript|application\/javascript)["'])/i;

// Runs once the page is final, since the router's data scripts in it differ per page.
export function withInlineScriptHashes(html: string): string {
    const hashes: string[] = [];
    for (const [, attrs, body] of html.matchAll(INLINE_SCRIPT)) {
        if (NON_JS_TYPE.test(attrs)) continue;
        // The browser hashes the text its parser hands on.
        const parsed = body.replace(/\r\n?/g, '\n').replaceAll('\0', '\uFFFD');
        hashes.push(`'sha256-${createHash('sha256').update(parsed).digest('base64')}'`);
    }
    return html.replace(/(<meta http-equiv="Content-Security-Policy" content="[^"]*?script-src[^;"]*)/, (directive) => {
        const missing = hashes.filter((hash) => !directive.includes(hash));
        return missing.length === 0 ? directive : `${directive} ${missing.join(' ')}`;
    });
}
