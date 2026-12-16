// The Download your mail section of Space's Mail settings: a row for each mailbox the user reads in Mail, their own and
// each team's, whose button downloads that mailbox as one zip, shown once the teams have loaded. A toast says that the
// download starts, and the browser's download bar shows the rest.

import { getMailExportUrl } from '@workspace/lib/api';
import { submitDownload } from '@workspace/lib/download';
import { useMailAccounts } from '@workspace/lib/mail';
import { Button } from '@workspace/ui/components/button';
import {
    ErrorState,
    LoadingState,
    SettingRow,
    SettingsRows,
    SettingsSection,
} from '@workspace/ui/components/layout/app';
import { Download } from 'lucide-react';

export function MailExportSection() {
    const { accounts, isPending, error, refetch } = useMailAccounts();

    if (isPending) return <LoadingState />;

    return (
        <SettingsSection
            title="Download your mail"
            description="A zip of .eml files, one folder per mail folder. Read and starred marks are not kept."
        >
            <SettingsRows>
                {accounts.map(({ ownerId, name, address }) => (
                    <SettingRow key={ownerId} label={name} description={address}>
                        <Button
                            variant="outline"
                            onClick={() => submitDownload(getMailExportUrl(ownerId), `"${address}"`)}
                        >
                            <Download />
                            Download
                        </Button>
                    </SettingRow>
                ))}
            </SettingsRows>
            {error && (
                <ErrorState
                    message="Couldn't load your team mailboxes."
                    detail={error.message}
                    action={<Button onClick={() => refetch()}>Try again</Button>}
                />
            )}
        </SettingsSection>
    );
}
