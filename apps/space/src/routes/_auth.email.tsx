// Space's Mail settings page: the mail preferences, a download of each mailbox, the away reply, and the email signature
// last, so its Save ends the page. For a user without any account in Mail, such as on a server with mail off, it shows
// the mail-off notice instead.

import { createFileRoute } from '@tanstack/react-router';
import { useHasMailAccount } from '@workspace/lib/public';
import { SettingsPage } from '@workspace/ui/components/layout/app';
import { MailOffState } from '@workspace/ui/components/mail';
import { AwayReplySection } from '../components/space/away-reply-section';
import { MailExportSection } from '../components/space/mail-export-section';
import { MailPrefsSection } from '../components/space/mail-prefs-section';
import { SignatureSection } from '../components/space/signature-section';

export const Route = createFileRoute('/_auth/email')({
    component: RouteComponent,
});

function RouteComponent() {
    const hasMailAccount = useHasMailAccount();

    if (!hasMailAccount) {
        return (
            <SettingsPage title="Mail">
                <MailOffState />
            </SettingsPage>
        );
    }

    return (
        <SettingsPage title="Mail">
            <div className="space-y-10">
                <MailPrefsSection />
                <MailExportSection />
                <div id="away-reply">
                    <AwayReplySection />
                </div>
                <SignatureSection />
            </div>
        </SettingsPage>
    );
}
