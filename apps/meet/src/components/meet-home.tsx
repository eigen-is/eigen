// Meet's start page: a field for the link of a meeting, and New in the sidebar, which makes a meeting for now or for
// later. A meeting for now opens at once, and one for later shows its link to send.

import { callUrl, openCall, parseCallLink, useCreateMeeting } from '@workspace/lib/call';
import { copyToClipboard } from '@workspace/lib/clipboard';
import type { MeetingRef } from '@workspace/lib/types/call';
import { Button } from '@workspace/ui/components/button';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@workspace/ui/components/dropdown-menu';
import { FormDialog } from '@workspace/ui/components/form-dialog';
import { FormShell } from '@workspace/ui/components/form-shell';
import { InputGroupButton } from '@workspace/ui/components/input-group';
import { Column, ColumnLayout, EmptyState } from '@workspace/ui/components/layout/app';
import { SidebarBody, SidebarPrimaryButton } from '@workspace/ui/components/layout/sidebar';
import type { SidebarProps } from '@workspace/ui/components/layout/sidebar/sidebar-container';
import { TextField } from '@workspace/ui/components/text-field';
import { useDialogValue } from '@workspace/ui/hooks/use-dialog-value';
import { Copy, Keyboard, Link, Plus } from 'lucide-react';
import { useState } from 'react';
import { markInstant } from '../lib/visitor';

export function MeetHome() {
    return (
        <ColumnLayout>
            <Column id="meetings" width="flex" onBack="sidebar">
                <div className="flex h-full flex-col overflow-y-auto">
                    {/* On one line with New in the sidebar. */}
                    <div className="app-gutter-x pt-[calc((var(--app-toolbar-h)-2.25rem)/2)]">
                        <JoinByLink />
                    </div>
                    <EmptyState hint="Use the “New” button to start a meeting." />
                </div>
            </Column>
        </ColumnLayout>
    );
}

export function MeetSidebar({ ownerId, condensed }: SidebarProps & { ownerId: string }) {
    const createMeeting = useCreateMeeting(ownerId);
    const later = useDialogValue<MeetingRef>();
    const create = (use: (meeting: MeetingRef) => void) =>
        createMeeting.mutate(
            { title: '', access: 'trusted' },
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
                </DropdownMenuContent>
            </DropdownMenu>
            {later.value && <JoiningInfo meeting={later.value} open={later.open} onOpenChange={later.setOpen} />}
        </SidebarBody>
    );
}

function JoinByLink() {
    const [link, setLink] = useState('');
    const isEmpty = link.trim() === '';
    const meeting = parseCallLink(link);
    return (
        <FormShell
            className="max-w-md"
            onSubmit={() => {
                if (!meeting) return false;
                openCall(meeting);
            }}
        >
            <TextField
                label="Enter a meeting link"
                labelClassName="sr-only"
                placeholder="Enter a meeting link"
                inputMode="url"
                autoCapitalize="none"
                spellCheck={false}
                value={link}
                onChange={setLink}
                problem={!isEmpty && !meeting && "That isn't a link of a meeting on this server."}
                addon={<Keyboard />}
                endAddon={
                    <InputGroupButton type="submit" size="sm" disabled={isEmpty}>
                        Join
                    </InputGroupButton>
                }
            />
        </FormShell>
    );
}

type JoiningInfoProps = { meeting: MeetingRef; open: boolean; onOpenChange: (open: boolean) => void };

function JoiningInfo({ meeting, open, onOpenChange }: JoiningInfoProps) {
    const url = callUrl(meeting);
    return (
        <FormDialog
            open={open}
            onOpenChange={onOpenChange}
            size="sm"
            title="Here's your joining information"
            description="Send this link to the people you want to meet. Save it, so you can use it later too."
        >
            <div className="flex items-center gap-3 rounded-md bg-muted p-3">
                <span className="min-w-0 flex-1 text-sm break-all">{url.replace(/^https?:\/\//, '')}</span>
                <Button className="shrink-0" onClick={() => copyToClipboard(url, 'Link copied')}>
                    <Copy />
                    Copy link
                </Button>
            </div>
        </FormDialog>
    );
}
