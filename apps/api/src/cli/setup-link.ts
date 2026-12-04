// The last step of ./eigen setup: it asks the running API for a fresh one-time setup link and prints it, with what
// the browser asks next. On a server that is set up already it prints where to sign in instead, and on a demo, which
// the seeder set up, where visitors enter it and how to turn on its hourly reset.

import { isDemo } from '../lib/config/env';
import type { SetupLink } from '../lib/setup/setup-token';
import { callControl } from './control-socket';
import { createUi, glyphLine } from './ui';

export async function setupLink(): Promise<void> {
    const ui = await createUi(true);
    const res = await callControl('/setup-link', ui.fail, { method: 'POST' });
    if (!res.ok) ui.fail(await res.text(), 'Run ./eigen logs eigen-api to see what went wrong.');
    const { setupUrl, signInUrl }: SetupLink = await res.json();

    let lines = [`Eigen is already set up. Sign in at ${signInUrl}.`];
    if (isDemo()) {
        lines = [
            `The demo is ready. Visitors enter it at ${new URL(signInUrl).origin}.`,
            '',
            'Turn on the hourly reset, which assumes Eigen in /opt/eigen:',
            'sudo cp scripts/systemd/eigen-demo-reset.* /etc/systemd/system/',
            'sudo systemctl daemon-reload && sudo systemctl enable --now eigen-demo-reset.timer',
        ];
    } else if (setupUrl) {
        lines = [
            'Finish the setup in your browser. Open this link:',
            setupUrl,
            '',
            "It asks for the name of your organization, the sender of Eigen's own mail, where to keep files, and your admin account.",
            'The link works once. Lost it? Run ./eigen setup again for a fresh one.',
            '',
            `Then sign in at ${signInUrl} to add your people.`,
        ];
    }
    console.log(
        [
            glyphLine('bar', ''),
            ...lines.map((line, index) => {
                if (index === lines.length - 1) return glyphLine('end', line);
                return glyphLine(index === 0 ? 'active' : 'bar', line);
            }),
        ].join('\n'),
    );
}
