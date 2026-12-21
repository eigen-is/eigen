import { createFileRoute } from '@tanstack/react-router';
import { CallWindow } from '../components/call-window';

export const Route = createFileRoute('/$ownerId/$mountId/$pathId')({
    component: DocumentCall,
});

function DocumentCall() {
    const { ownerId, mountId, pathId } = Route.useParams();
    return <CallWindow place={{ ownerId, mountId, pathId }} />;
}
