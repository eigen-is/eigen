// Meet's start page, which lists the meetings of the coming week, and New in its sidebar, which makes a meeting for now
// or for later, or joins one by its link. A meeting for now opens at once, one for later shows its link to send, and one
// for a set time is made in Calendar.

import { useIsGuest } from '@workspace/lib/auth';
import { newCallEventLink } from '@workspace/lib/calendar';
import { callUrl, openCall, parseCallLink, useCreateMeeting } from '@workspace/lib/call';
import type { MeetingRef } from '@workspace/lib/types/call';
import { DEFAULT_MEETING_ACCESS } from '@workspace/lib/types/call';
import { CopyInput } from '@workspace/ui/components/copy-input';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@workspace/ui/components/dropdown-menu';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { Column, ColumnLayout } from '@workspace/ui/components/layout/app';
import { SidebarBody, SidebarPrimaryButton } from '@workspace/ui/components/layout/sidebar';
import type { SidebarProps } from '@workspace/ui/components/layout/sidebar/sidebar-container';
import { TextField } from '@workspace/ui/components/text-field';
import { useDialogValue } from '@workspace/ui/hooks/use-dialog-value';
import { CalendarPlus, Keyboard, Link, Plus } from 'lucide-react';
import { useState } from 'react';
import { markInstant } from '../lib/visitor';
import { MeetingList, NoMeetings } from './meeting-list';

export function MeetHome({ ownerId }: { ownerId: string }) {
    const isGuest = useIsGuest(); // and so without a calendar
    return (
        <ColumnLayout>
            <Column id="meetings" width="flex" onBack="sidebar">
                {isGuest ? <NoMeetings /> : <MeetingList ownerId={ownerId} />}
            </Column>
        </ColumnLayout>
    );
}

export function MeetSidebar({ ownerId, condensed }: SidebarProps & { ownerId: string }) {
    const createMeeting = useCreateMeeting(ownerId);
    const later = useDialogValue<MeetingRef>();
    const [joining, setJoining] = useState(false);
    const create = (use: (meeting: MeetingRef) => void) =>
        createMeeting.mutate(
            { title: '', access: DEFAULT_MEETING_ACCESS },
            { onSuccess: ({ id }) => use({ ownerId, meetingId: id }) },
        );

    return (
        <SidebarBody>
            <DropdownMenu>
                {/* A pending button blocks only its click, and the menu opens before that, as the pointer goes down. */}
                <DropdownMenuTrigger asChild disabled={createMeeting.isPending}>
                    <SidebarPrimaryButton label="New" condensed={condensed} pending={createMeeting.isPending} />
                </DropdownMenuTrigger>
                <DropdownMenuContent align={condensed ? 'center' : 'start'}>
                    <DropdownMenuItem onClick={() => create(later.openDialog)}>
                        <Link />
                        Create a meeting for later
                    </DropdownMenuItem>
                    <DropdownMenuItem
                        onClick={() =>
                            create((meeting) => {
                                markInstant(meeting);
                                openCall(meeting);
                            })
                        }
                    >
                        <Plus />
                        Start an instant meeting
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                        <a href={newCallEventLink()}>
                            <CalendarPlus />
                            Schedule in Calendar
                        </a>
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setJoining(true)}>
                        <Keyboard />
                        Join with a link
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
            {later.value && <JoiningInfo meeting={later.value} open={later.open} onOpenChange={later.setOpen} />}
            <JoinDialog open={joining} onOpenChange={setJoining} />
        </SidebarBody>
    );
}

type JoinDialogProps = { open: boolean; onOpenChange: (open: boolean) => void };

export function JoinDialog({ open, onOpenChange }: JoinDialogProps) {
    return (
        <FormDialog open={open} onOpenChange={onOpenChange} title="Join with a link">
            <JoinForm />
        </FormDialog>
    );
}

function JoinForm() {
    const [link, setLink] = useState('');
    const meeting = parseCallLink(link);
    return (
        <FormDialogForm
            changed={link !== ''}
            submitLabel="Join"
            onSubmit={() => {
                if (!meeting) return false;
                openCall(meeting);
            }}
        >
            <TextField
                label="Meeting link"
                inputMode="url"
                autoCapitalize="none"
                spellCheck={false}
                value={link}
                onChange={setLink}
                problem={
                    !meeting && (link.trim() ? "That isn't a link of a meeting on this server" : 'Enter a meeting link')
                }
            />
        </FormDialogForm>
    );
}

type JoiningInfoProps = { meeting: MeetingRef; open: boolean; onOpenChange: (open: boolean) => void };

function JoiningInfo({ meeting, open, onOpenChange }: JoiningInfoProps) {
    return (
        <FormDialog
            open={open}
            onOpenChange={onOpenChange}
            size="sm"
            title="Here's your joining information"
            description="Send this link to the people you want to meet. Save it, so you can use it later too."
        >
            <CopyInput value={callUrl(meeting)} successMessage="Link copied" />
        </FormDialog>
    );
}
