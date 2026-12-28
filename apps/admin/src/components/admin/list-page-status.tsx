// What a page of Admin, such as Users or Teams, shows in place of its list and detail until the list is there: a loader,
// or why it failed to load. A page without its list can't tell whether the item its URL names exists.

import { Column, ColumnLayout, LoadErrorState, LoadingState } from '@workspace/ui/components/layout/app';

export function ListPageStatus({ what, error }: { what: string; error: Error | null }) {
    return (
        <ColumnLayout>
            <Column id="list" width="flex" onBack="sidebar">
                {error ? <LoadErrorState what={what} error={error} /> : <LoadingState />}
            </Column>
        </ColumnLayout>
    );
}
