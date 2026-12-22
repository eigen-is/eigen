// Meet's start page: New meet, which makes a meeting and opens its call in this tab. The meetings of your calendar come
// here later.

import { openCallWindow, useCreateMeeting } from '@workspace/lib/call';
import { EmptyState } from '@workspace/ui/components/layout/app';
import { SidebarBody, SidebarPrimaryButton } from '@workspace/ui/components/layout/sidebar';
import type { SidebarProps } from '@workspace/ui/components/layout/sidebar/sidebar-container';

export function MeetHome() {
    return <EmptyState message="Start a meeting with New meet." hint="Meetings from your calendar will show here." />;
}

export function MeetSidebar({ ownerId, condensed }: SidebarProps & { ownerId: string }) {
    const createMeeting = useCreateMeeting(ownerId);
    const start = async () => {
        const { id } = await createMeeting.mutateAsync({ title: '', access: 'trusted' });
        openCallWindow({ ownerId, meetingId: id });
    };
    return (
        <SidebarBody>
            <SidebarPrimaryButton
                label="New meet"
                condensed={condensed}
                pending={createMeeting.isPending}
                onClick={start}
            />
        </SidebarBody>
    );
}
