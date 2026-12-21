// Meet's start page: a button that makes a Meeting and opens its call, the calls going on in the user's documents,
// chats and Meetings, and the Meetings themselves with their link and who can join.

import { useIsGuest } from '@workspace/lib/auth';
import {
    callUrl,
    openCallWindow,
    useCreateMeeting,
    useDeleteMeeting,
    useLiveCalls,
    useMeetings,
    useUpdateMeeting,
} from '@workspace/lib/call';
import { copyToClipboard } from '@workspace/lib/clipboard';
import { MEETING_TITLE_MAX_LENGTH } from '@workspace/lib/constants/call';
import { formatDayMonth } from '@workspace/lib/date';
import type { Meeting, MeetingAccess } from '@workspace/lib/types/call';
import { callPlaceKey } from '@workspace/lib/types/call';
import { Button } from '@workspace/ui/components/button';
import { CallFaces } from '@workspace/ui/components/call/call-faces';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { Column, ColumnLayout } from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { SelectField } from '@workspace/ui/components/select-field';
import { TextField } from '@workspace/ui/components/text-field';
import { Link, Pencil, Phone, Plus, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { useState } from 'react';

const ACCESS_OPTIONS: { value: MeetingAccess; label: string }[] = [
    { value: 'open', label: 'Open: anyone with the link' },
    { value: 'trusted', label: 'Trusted: colleagues, others ask' },
    { value: 'restricted', label: 'Restricted: everyone asks' },
];

const ACCESS_LABELS: Record<MeetingAccess, string> = { open: 'Open', trusted: 'Trusted', restricted: 'Restricted' };

export function MeetHome({ ownerId }: { ownerId: string }) {
    const isGuest = useIsGuest();
    const { data: calls = [] } = useLiveCalls();

    return (
        <ColumnLayout>
            <Column id="meet" width="flex">
                <div className="mx-auto w-full max-w-3xl space-y-8 p-6">
                    <Section title="Going on now" empty="Nobody is in a call you can join.">
                        {calls.map(({ place, title, people }) => (
                            <Row
                                key={callPlaceKey(place)}
                                title={title || 'Call'}
                                detail={<CallFaces people={people} />}
                            >
                                <Button size="sm" onClick={() => openCallWindow(place)}>
                                    Join
                                </Button>
                            </Row>
                        ))}
                    </Section>
                    {!isGuest && <Meetings ownerId={ownerId} />}
                </div>
            </Column>
        </ColumnLayout>
    );
}

function Meetings({ ownerId }: { ownerId: string }) {
    const { data: meetings = [] } = useMeetings(ownerId);
    const deleteMeeting = useDeleteMeeting(ownerId);
    const [formFor, setFormFor] = useState<Meeting | 'new' | null>(null);
    const [deleting, setDeleting] = useState<Meeting | null>(null);

    return (
        <>
            <Section
                title="Your meetings"
                empty="A meeting is a link you can send to anyone."
                action={
                    <Button onClick={() => setFormFor('new')}>
                        <Plus />
                        New meeting
                    </Button>
                }
            >
                {meetings.map((meeting) => (
                    <Row
                        key={meeting.id}
                        title={meeting.title || 'Meeting'}
                        detail={`${ACCESS_LABELS[meeting.access]}, made ${formatDayMonth(meeting.createdAt)}`}
                    >
                        <TooltipButton
                            icon={Link}
                            tooltipText="Copy link"
                            onClick={() => copyToClipboard(callUrl({ ownerId, meetingId: meeting.id }), 'Link copied')}
                        />
                        <TooltipButton
                            icon={Pencil}
                            tooltipText="Name and who can join"
                            onClick={() => setFormFor(meeting)}
                        />
                        <TooltipButton icon={Trash2} tooltipText="Delete" onClick={() => setDeleting(meeting)} />
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() => openCallWindow({ ownerId, meetingId: meeting.id })}
                        >
                            <Phone />
                            Start
                        </Button>
                    </Row>
                ))}
            </Section>
            <FormDialog
                open={formFor !== null}
                onOpenChange={(open) => !open && setFormFor(null)}
                title={formFor === 'new' ? 'New meeting' : 'Meeting'}
            >
                <MeetingForm
                    ownerId={ownerId}
                    meeting={formFor === 'new' || formFor === null ? undefined : formFor}
                    onDone={() => setFormFor(null)}
                />
            </FormDialog>
            <ConfirmDialog
                open={deleting !== null}
                onOpenChange={(open) => !open && setDeleting(null)}
                title="Delete this meeting?"
                description="Its link stops working, and a call that goes on ends."
                confirmText="Delete"
                destructive
                onConfirm={() => deleting && deleteMeeting.mutateAsync(deleting.id)}
            />
        </>
    );
}

function MeetingForm({ ownerId, meeting, onDone }: { ownerId: string; meeting?: Meeting; onDone: () => void }) {
    const createMeeting = useCreateMeeting(ownerId);
    const updateMeeting = useUpdateMeeting(ownerId);
    const before = { title: meeting?.title ?? '', access: meeting?.access ?? 'trusted' };
    const [title, setTitle] = useState(before.title);
    const [access, setAccess] = useState<MeetingAccess>(before.access);

    const submit = async () => {
        if (meeting) {
            await updateMeeting.mutateAsync({ id: meeting.id, title: title.trim(), access });
        } else {
            const { id } = await createMeeting.mutateAsync({ title: title.trim(), access });
            openCallWindow({ ownerId, meetingId: id });
        }
        onDone();
    };

    return (
        <FormDialogForm
            onSubmit={submit}
            changed={title !== before.title || access !== before.access}
            submitLabel={meeting ? 'Save' : 'Create and join'}
        >
            <TextField label="Name" value={title} onChange={setTitle} maxLength={MEETING_TITLE_MAX_LENGTH} />
            <SelectField label="Who can join" value={access} onChange={setAccess} options={ACCESS_OPTIONS} />
        </FormDialogForm>
    );
}

type SectionProps = { title: string; empty: string; action?: ReactNode; children: ReactNode[] };

function Section({ title, empty, action, children }: SectionProps) {
    return (
        <section className="space-y-3">
            <div className="flex min-h-9 items-center justify-between">
                <h2 className="text-lg font-semibold">{title}</h2>
                {action}
            </div>
            {children.length > 0 ? (
                <ul className="divide-y rounded-lg border">{children}</ul>
            ) : (
                <p className="text-sm text-muted-foreground">{empty}</p>
            )}
        </section>
    );
}

function Row({ title, detail, children }: { title: string; detail: ReactNode; children: ReactNode }) {
    return (
        <li className="flex items-center gap-2 px-4 py-2.5">
            <div className="min-w-0 flex-1 space-y-0.5">
                <p className="truncate text-sm font-medium">{title}</p>
                <div className="text-xs text-muted-foreground">{detail}</div>
            </div>
            {children}
        </li>
    );
}
