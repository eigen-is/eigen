// The command line inside the API image, which the eigen launcher runs for every step that reads or writes the
// install, such as configure, status, backup and restore. It parses one command's flags the same way for all of
// them, prints the usage on --help, and refuses an unknown flag or argument with exit code 2, as the launcher does.

import type { ParseArgsConfig } from 'node:util';
import { parseArgs } from 'node:util';
import { BACKUP_OPTIONS, BACKUP_USAGE, backup } from './backup';
import { BOOTSTRAP_OPTIONS, BOOTSTRAP_USAGE, bootstrap } from './bootstrap';
import { CONFIGURE_OPTIONS, CONFIGURE_USAGE, configure } from './configure';
import { RESET_TWO_FACTOR_USAGE, resetTwoFactor } from './reset-2fa';
import { RESET_PASSWORD_OPTIONS, RESET_PASSWORD_USAGE, resetPassword } from './reset-password';
import { RESTART_NOTICE_OPTIONS, RESTART_NOTICE_USAGE, restartNotice } from './restart-notice';
import { RESTORE_OPTIONS, RESTORE_USAGE, restore } from './restore';
import { setupLink } from './setup-link';
import { STATUS_OPTIONS, STATUS_USAGE, status } from './status';
import { refuseUsage } from './ui';
import { UPDATE_CHECK_OPTIONS, UPDATE_CHECK_USAGE, updateCheck } from './update-check';

// --help prints the usage; a flag the command does not know, or one argument more than it takes, is refused with it.
function parseFlags<T extends NonNullable<ParseArgsConfig['options']>>(
    args: string[],
    options: T,
    usage: string,
    positionals = 0,
) {
    if (args.includes('--help') || args.includes('-h')) {
        console.log(usage);
        process.exit(0);
    }
    const parse = () => parseArgs({ args, options, allowPositionals: true });
    let parsed: ReturnType<typeof parse>;
    try {
        parsed = parse();
    } catch (error) {
        if (!(error instanceof Error)) throw error;
        // Worded like the launcher's refusal, without the advice about -- that follows the option's name.
        const unknown = /^Unknown option '(.+?)'/.exec(error.message)?.[1];
        return refuseUsage(unknown ? `Unknown argument "${unknown}".` : error.message, usage);
    }
    const extra = parsed.positionals[positionals];
    if (extra !== undefined) refuseUsage(`Unknown argument "${extra}".`, usage);
    return parsed;
}

// setup-link is run by the launcher alone, which passes it nothing.
const COMMANDS = new Map<string, (args: string[]) => Promise<void>>([
    ['bootstrap', (args) => bootstrap(parseFlags(args, BOOTSTRAP_OPTIONS, BOOTSTRAP_USAGE).values)],
    ['configure', (args) => configure(parseFlags(args, CONFIGURE_OPTIONS, CONFIGURE_USAGE).values)],
    ['status', (args) => status(parseFlags(args, STATUS_OPTIONS, STATUS_USAGE).values)],
    [
        'reset-password',
        (args) => {
            const { values, positionals } = parseFlags(args, RESET_PASSWORD_OPTIONS, RESET_PASSWORD_USAGE, 1);
            return resetPassword(positionals[0], values);
        },
    ],
    ['reset-2fa', (args) => resetTwoFactor(parseFlags(args, {}, RESET_TWO_FACTOR_USAGE, 1).positionals[0])],
    ['setup-link', setupLink],
    ['backup', (args) => backup(parseFlags(args, BACKUP_OPTIONS, BACKUP_USAGE).values)],
    [
        'restore',
        (args) => {
            const { values, positionals } = parseFlags(args, RESTORE_OPTIONS, RESTORE_USAGE, 1);
            return restore(positionals[0], values);
        },
    ],
    ['update-check', (args) => updateCheck(parseFlags(args, UPDATE_CHECK_OPTIONS, UPDATE_CHECK_USAGE).values)],
    ['restart-notice', (args) => restartNotice(parseFlags(args, RESTART_NOTICE_OPTIONS, RESTART_NOTICE_USAGE).values)],
]);

const USAGE = `Usage: eigen <command> [flags]

Commands:
  bootstrap        Write the launcher, Compose files and a starter .env.production into /out
  configure        Ask the setup questions and write .env.production
  status           Report on the running server (run by ./eigen status)
  reset-password   Set a new password for an account and sign it out everywhere
  reset-2fa        Turn off 2FA for an account that lost its authenticator and recovery codes
  setup-link       Print a fresh one-time setup link, or where to sign in once set up
  backup           Back up the whole server into backups/ while Eigen runs
  restore          Put a whole-server archive back (run by ./eigen restore)
  update-check     Print what changed since a version, and ask about breaking changes (run by ./eigen update)
  restart-notice   Tell every open tab that Eigen restarts soon, or take that back (run by ./eigen update and rollback)`;

const [command = '', ...args] = process.argv.slice(2);
const run = COMMANDS.get(command);
if (!run) {
    console.error(command ? `Unknown command "${command}".\n\n${USAGE}` : USAGE);
    process.exit(2);
}
await run(args);
