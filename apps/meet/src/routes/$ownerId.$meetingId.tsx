import { createFileRoute } from '@tanstack/react-router';
import { CallPage } from '../components/call-page';

export const Route = createFileRoute('/$ownerId/$meetingId')({
    component: MeetingCall,
});

function MeetingCall() {
    return <CallPage meeting={Route.useParams()} />;
}
