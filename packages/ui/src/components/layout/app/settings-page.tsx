// A page of settings or of one form, such as Space's Personal info, Admin's Server settings or a contact's edit: its
// title and the sections under it, as wide as the website's articles. On a phone a bar above it holds the back arrow,
// which opens the sidebar unless the page goes back to something else, such as the contact.

import type { ReactNode } from 'react';
import { Column, ColumnLayout, PAGE_SCROLL_ID } from './column-layout';

type SettingsPageProps = {
    title: string;
    onBack?: () => void;
    children: ReactNode;
};

export function SettingsPage({ title, onBack, children }: SettingsPageProps) {
    return (
        <ColumnLayout>
            <Column id="detail" width="flex" onBack={onBack ?? 'sidebar'}>
                <div data-scroll-restoration-id={PAGE_SCROLL_ID} className="h-full overflow-y-auto">
                    <div className="app-gutter-x pt-4 pb-12 sm:pt-8">
                        <div className="app-reading">
                            <h1 className="eigen-heading mb-6">{title}</h1>
                            {/* In a box of its own, so the first section is a first child and adds no space under the
                                title. */}
                            <div>{children}</div>
                        </div>
                    </div>
                </div>
            </Column>
        </ColumnLayout>
    );
}
