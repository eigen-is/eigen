// What a page of a list and its details, such as Contacts or Admin's Users, shows in place of both until the list is
// there: a loader, or why it failed to load. A page without its list can't tell whether the item its URL names exists.
// On a phone it keeps the way back to the sidebar, which a chat's room, whose list is the sidebar, needs too.

import { Column, ColumnLayout } from './column-layout';
import type { LoadStatusProps } from './error-state';
import { LoadStatus } from './error-state';

export function ListPageStatus(props: LoadStatusProps) {
    return (
        <ColumnLayout>
            <Column id="list" width="flex" onBack="sidebar">
                <LoadStatus {...props} />
            </Column>
        </ColumnLayout>
    );
}
