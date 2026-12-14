// The landing page's Join the waitlist card: an email and a note, sent through useJoinWaitlist from a page form, so
// an address that is none says so under its field and leaving with something typed asks first. The landing page shows
// it once a visitor clicks Join waitlist, when the server's admin turned the waitlist on; a join closes it, and Cancel
// closes it without asking.

import { WAITLIST_NOTES_MAX_LENGTH } from '@workspace/lib/constants/public';
import { useJoinWaitlist } from '@workspace/lib/public';
import { cleanAddress, EMAIL_MAX_LENGTH, FIELD_MESSAGES, validateEmailAddress } from '@workspace/lib/validation';
import { Card, CardContent, CardHeader, CardTitle } from '@workspace/ui/components/card';
import { Label } from '@workspace/ui/components/label';
import { PageForm } from '@workspace/ui/components/layout/app';
import { TextField } from '@workspace/ui/components/text-field';
import { Textarea } from '@workspace/ui/components/textarea';
import { useState } from 'react';

export function WaitlistForm({ onClose }: { onClose: () => void }) {
    const [email, setEmail] = useState('');
    const [notes, setNotes] = useState('');
    const joinWaitlist = useJoinWaitlist();
    const problem = !validateEmailAddress(email) && FIELD_MESSAGES.invalidEmail;

    return (
        <Card className="w-full max-w-md text-left">
            <CardHeader>
                <CardTitle>Join the waitlist</CardTitle>
            </CardHeader>
            <CardContent>
                <PageForm
                    changed={email !== '' || notes !== ''}
                    onCancel={onClose}
                    submitLabel="Join waitlist"
                    onSubmit={async () => {
                        if (problem) return false;
                        await joinWaitlist.mutateAsync({ email: cleanAddress(email), notes });
                        onClose();
                    }}
                >
                    <TextField
                        label="Email"
                        type="text"
                        inputMode="email"
                        autoComplete="email"
                        maxLength={EMAIL_MAX_LENGTH}
                        placeholder="you@example.com"
                        value={email}
                        onChange={setEmail}
                        problem={problem}
                    />
                    <div className="space-y-2">
                        <Label htmlFor="notes">Notes (optional)</Label>
                        <Textarea
                            id="notes"
                            placeholder="What would you use Eigen for?"
                            value={notes}
                            onChange={(e) => setNotes(e.target.value)}
                            maxLength={WAITLIST_NOTES_MAX_LENGTH}
                        />
                    </div>
                </PageForm>
            </CardContent>
        </Card>
    );
}
