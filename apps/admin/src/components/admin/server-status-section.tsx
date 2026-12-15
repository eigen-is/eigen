// The Server section of the admin's Server settings page: the web address and mail domain the server was set up with,
// the version, how it sends mail, its free disk space and its HTTPS certificate. It shows what the eigen status command
// reports, read-only, since only the command line changes these.

import { formatDate } from '@workspace/lib/date';
import { formatFileSize } from '@workspace/lib/format';
import { useServerStatus } from '@workspace/lib/settings';
import { SettingsSection } from '@workspace/ui/components/layout/app';
import { DetailRow, DetailRows } from './detail-row';

type ServerStatusSectionProps = {
    domain: string;
    mailDomain: string;
};

export function ServerStatusSection({ domain, mailDomain }: ServerStatusSectionProps) {
    const { data: status } = useServerStatus();

    return (
        <SettingsSection
            title="Server"
            description="The web address and mail domain are set at first setup; changing them would lock every user out."
        >
            <DetailRows>
                <DetailRow label="Web address">{domain}</DetailRow>
                <DetailRow label="Mail domain">{mailDomain}</DetailRow>
                {status && (
                    <>
                        <DetailRow label="Version">
                            {[status.version, status.commit, status.builtAt && formatDate(status.builtAt)]
                                .filter(Boolean)
                                .join(' · ')}
                        </DetailRow>
                        <DetailRow label="Mail">
                            {status.mailEnabled
                                ? 'Mailboxes on this server'
                                : status.relayHost
                                  ? `No mailboxes; mail goes out through ${status.relayHost}`
                                  : 'No mailboxes and no relay: this server sends no email. Run ./eigen setup to name one.'}
                        </DetailRow>
                        <DetailRow label="Disk">
                            {`${formatFileSize(status.diskFree, 1)} free of ${formatFileSize(status.diskTotal, 1)}`}
                        </DetailRow>
                        <DetailRow label="Certificate">
                            {status.certExpiresAt
                                ? `Expires ${formatDate(status.certExpiresAt)}${status.certSelfSigned ? ', self-signed' : ''}`
                                : status.bundledCaddy
                                  ? status.domain === 'localhost'
                                      ? "The bundled Caddy's local certificate"
                                      : 'Managed by the bundled Caddy'
                                  : 'None on this server; a web server in front of Eigen holds it'}
                        </DetailRow>
                    </>
                )}
            </DetailRows>
        </SettingsSection>
    );
}
