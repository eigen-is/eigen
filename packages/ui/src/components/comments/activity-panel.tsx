// A document's activity list: its file history, newest first, as rows that open in the editor the card or the comment
// they name. Rows of other events, such as a rename, stay inert. A host shows it where it shows the comment list, such
// as the comments column, whose frame scrolls it.

import { useFileHistory } from '@workspace/lib/drive';
import type { DrivePath } from '@workspace/lib/types/drive';
import { ActivityEventList } from '../drive/activity-event-list';
import { EmptyState } from '../layout/app/empty-state';
import { LoadErrorState } from '../layout/app/error-state';

type ActivityPanelProps = {
    path: DrivePath;
    // Opens the card a row names by its id, such as a card added to a column.
    onOpenCard: (cardId: string) => void;
    // Opens the comment a row names by its chat name. The host decides whether it opens live or as deleted.
    onOpenChat: (chatName: string) => void;
};

export function ActivityPanel({ path, onOpenCard, onOpenChat }: ActivityPanelProps) {
    const { data: events, error } = useFileHistory(path.ownerId, path.mountId, path.id, 50);

    // Nothing shows while the first fetch runs, so "No activity" never flashes.
    if (!events) return error ? <LoadErrorState what="the activity" error={error} /> : null;
    return events.length === 0 ? (
        <EmptyState message="No activity" />
    ) : (
        <div className="pt-[calc(var(--app-gutter-y)-0.625rem)] pb-1">
            <ActivityEventList
                path={path}
                events={events}
                onOpenCard={({ cardId, chatName }) => {
                    if (cardId) onOpenCard(cardId);
                    else if (chatName) onOpenChat(chatName);
                }}
            />
        </div>
    );
}
