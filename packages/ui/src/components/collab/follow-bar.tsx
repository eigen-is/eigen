// The small bar low over the document while you follow someone: whom, or that it waits for them, and a Stop button.
// AppShell draws it for every editor, at the foot of the page above the strips that speak to every app.

import { cn } from '@workspace/ui/lib/utils';
import { Button } from '../button';
import { useLayout } from '../layout/app/layout-context';
import { FOLLOW_UI } from './own-input';
import { usePersonName } from './people-row';
import type { DocumentPerson } from './use-document-people';

export function FollowBar() {
    const { documentPeople } = useLayout();
    if (!documentPeople?.followed) return null;
    const { followed, waiting, follow } = documentPeople;
    return <Bar person={followed} waiting={waiting} onStop={() => follow(null)} />;
}

function Bar({ person, waiting, onStop }: { person: DocumentPerson; waiting: boolean; onStop: () => void }) {
    const { isMobile } = useLayout();
    const name = usePersonName(person);
    return (
        // Over what an editor floats in its content, such as a sheet's scrollbars, and under every menu and dialog.
        <div className="relative z-40">
            <div
                className={cn(
                    'pointer-events-none absolute inset-x-0 flex justify-center px-4',
                    // Above the row of slides a deck has at the foot of a phone.
                    isMobile ? 'bottom-36' : 'bottom-12',
                )}
            >
                <div
                    {...FOLLOW_UI}
                    className="pointer-events-auto flex min-w-0 items-center gap-2 rounded-md border bg-popover py-1 pr-1 pl-3 text-sm shadow-md"
                >
                    <span role="status" className="truncate">
                        {waiting ? `Waiting for ${name}` : `Following ${name}`}
                    </span>
                    <Button
                        variant="secondary"
                        size="sm"
                        // The focus stays in the document, as at a click on a picture.
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={onStop}
                    >
                        Stop
                    </Button>
                </div>
            </div>
        </div>
    );
}
