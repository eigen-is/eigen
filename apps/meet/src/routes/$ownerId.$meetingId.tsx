import { createFileRoute } from '@tanstack/react-router';
import { CallWindow } from '../components/call-window';

export const Route = createFileRoute('/$ownerId/$meetingId')({
    component: MeetingCall,
});

function MeetingCall() {
    const { ownerId, meetingId } = Route.useParams();
    return <CallWindow place={{ ownerId, meetingId }} />;
}
