// Space's Integrations page: the username and app passwords a calendar, contacts, mail or file app signs in to Eigen
// with, and the addresses it connects to. A confirm with SSO comes back here, with the code of its failure when it
// failed, for the Sign-in section to show. Mail's section shows only to a user with a mailbox here, their own or a
// team's, and names each team's address, since the Sign-in section has the user's own. A list that fails to load says so.

import { createFileRoute } from '@tanstack/react-router';
import { API_HOST, DAV_HOST, SERVER_HOSTNAME } from '@workspace/lib/api';
import { useCalendars } from '@workspace/lib/calendar';
import { useMounts } from '@workspace/lib/drive';
import { useMyTeams } from '@workspace/lib/home';
import { useMailAccounts } from '@workspace/lib/mail';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { CopyInput } from '@workspace/ui/components/copy-input';
import { SettingsPage, SettingsRows, SettingsSection } from '@workspace/ui/components/layout/app';
import { AppPasswords } from '../components/space/app-passwords';

export const Route = createFileRoute('/_auth/services')({
    component: ServicesComponent,
});

function ServicesComponent() {
    const { user } = Route.useRouteContext();
    const { accounts: mailAccounts } = useMailAccounts();
    const teamMailboxes = mailAccounts.filter((account) => account.ownerId !== user.id);
    const webdavBase = `${API_HOST}/webdav`;
    const { data: personalMounts, error: mountsError } = useMounts(user.id);
    // CalDAV serves the viewer's own calendars only, so the per-calendar addresses list no shared or team calendar.
    const { data: calendars, error: calendarsError } = useCalendars(user.id);
    const { data: teams, error: teamsError } = useMyTeams();

    return (
        <SettingsPage title="Integrations">
            <p className="text-sm text-muted-foreground">
                {mailAccounts.length > 0
                    ? 'Use your calendars, contacts, mail and files in other apps, such as Thunderbird, Apple Mail or Finder.'
                    : 'Use your calendars, contacts and files in other apps, such as Thunderbird or Finder.'}{' '}
                Every app signs in with your username and an app password.
            </p>
            {!teams && teamsError && <p className="text-sm text-destructive">Could not load your teams.</p>}

            <AppPasswords email={user.email} />

            <SettingsSection
                title="Calendar (CalDAV)"
                description="An app that takes one calendar at a time uses that calendar's own address."
            >
                <SettingsRows wideControls>
                    <CopyInput label="Server URL" value={`${DAV_HOST}/`} />
                    <CopyInput label="Server URL (Thunderbird)" value={`${DAV_HOST}/calendars/${user.id}/`} />
                    {calendars?.map((calendar) => (
                        <CopyInput
                            key={calendar.id}
                            label={`Calendar — ${calendar.name}`}
                            value={`${DAV_HOST}/calendars/${user.id}/${encodeURIComponent(calendar.id)}/`}
                        />
                    ))}
                </SettingsRows>
                {!calendars && calendarsError && (
                    <p className="text-sm text-destructive">Could not load your calendars.</p>
                )}
            </SettingsSection>

            <SettingsSection title="Contacts (CardDAV)">
                <SettingsRows wideControls>
                    <CopyInput label="Server URL" value={`${DAV_HOST}/`} />
                    <CopyInput label="Server URL (address book)" value={`${DAV_HOST}/addressbooks/${user.id}/`} />
                </SettingsRows>
            </SettingsSection>

            {mailAccounts.length > 0 && (
                <SettingsSection
                    title="Mail (IMAP)"
                    description={
                        teamMailboxes.length > 0 &&
                        "A team's mailbox takes the team's address as its username, with your own app password."
                    }
                >
                    <SettingsRows wideControls>
                        <CopyInput label="IMAP server" description="Port 993, SSL/TLS." value={SERVER_HOSTNAME} />
                        <CopyInput label="SMTP server" description="Port 465, SSL/TLS." value={SERVER_HOSTNAME} />
                        {teamMailboxes.map((account) => (
                            <CopyInput
                                key={account.ownerId}
                                label={`Username — ${account.name}`}
                                value={account.address}
                            />
                        ))}
                    </SettingsRows>
                </SettingsSection>
            )}

            <SettingsSection title="Drive (WebDAV)" description="Each drive has its own address.">
                <SettingsRows wideControls>
                    {personalMounts?.map((mount) => (
                        <CopyInput
                            key={mount.id}
                            label={`Personal — ${mount.name}`}
                            value={`${webdavBase}/${user.id}/${mount.id}/`}
                        />
                    ))}
                    {teams?.flatMap((team) =>
                        team.mounts.map((mount) => (
                            <CopyInput
                                key={`${team.id}-${mount.id}`}
                                label={`${team.name} — ${mount.name}`}
                                value={`${webdavBase}/${teamOwnerId(team.id)}/${mount.id}/`}
                            />
                        )),
                    )}
                </SettingsRows>
                {!personalMounts && mountsError && (
                    <p className="text-sm text-destructive">Could not load your drives.</p>
                )}
            </SettingsSection>
        </SettingsPage>
    );
}
