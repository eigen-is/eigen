// The Download your mail section of Space's Mail settings: a row for each mailbox the user reads in Mail, their own and
// each team's, whose button downloads that mailbox as one zip, shown once the teams have loaded. The browser's
// download bar shows a download going, so nothing here does; a refusal comes back as a toast.

import { useExportMailbox, useMailAccounts } from '@workspace/lib/mail';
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
    const exportMailbox = useExportMailbox();

    if (isPending) return <LoadingState />;

    return (
        <SettingsSection
            title="Download your mail"
            description="A zip with a folder for each mail folder and one .eml file per message. Read and starred marks are not kept."
        >
            <SettingsRows>
                {accounts.map((account) => (
                    <SettingRow key={account.ownerId} label={account.name} description={account.address}>
                        <Button variant="outline" onClick={() => exportMailbox(account.ownerId)}>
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
