// The page shell every app screen is built from: ColumnLayout lays its Columns side by side, and on a phone shows
// only the one named mobileColumn. Each Column has a toolbar bar whose bottom border fades in once its content
// scrolls, and on a phone a back chevron that runs onBack or opens the sidebar. A Column's width is its role on the
// page, such as the main or a list, and layout.css says how wide each role is on a desktop, a tablet and a phone.

import { cn } from '@workspace/ui/lib/utils';
import type { ReactNode } from 'react';
import { createContext, useCallback, useContext, useRef, useState } from 'react';
import { BackButton } from '../toolbar/back-button';
import { useLayout } from './layout-context';

export type ColumnWidth = 'flex' | 'sidebar' | 'list' | 'detail' | 'panel';

const WIDTH_CLASS: Record<ColumnWidth, string> = {
    flex: 'app-main',
    sidebar: 'app-sidebar',
    list: 'app-list',
    detail: 'app-detail',
    panel: 'app-panel',
};

type ColumnContextType = {
    mobileColumn: string | null;
};

// Mark the scroll box of a page's list or sections, and of a list that scrolls in a box of its own inside it, which the
// router puts at the top of a new page and back restores.
export const PAGE_SCROLL_ID = 'page';
export const LIST_SCROLL_ID = 'list';

const ColumnContext = createContext<ColumnContextType>({ mobileColumn: null });

type ColumnProps = {
    id: string;
    width: ColumnWidth;
    toolbar?: ReactNode;
    // 'always' keeps the toolbar border for a column with a canvas below, such as a doc's.
    toolbarBorder?: 'auto' | 'always';
    // 'sidebar' opens the phone's sidebar, and shows no back where the app has no collapsible sidebar.
    onBack?: (() => void) | 'sidebar';
    children: ReactNode;
    className?: string;
};

function Column({ id, width, toolbar, toolbarBorder = 'auto', onBack, children, className }: ColumnProps) {
    const { isMobile, sidebarMode, setSidebarOpen } = useLayout();
    const { mobileColumn } = useContext(ColumnContext);
    const [scrolled, setScrolled] = useState(false);
    const cleanupRef = useRef<(() => void) | null>(null);

    // A scroll inside `children` doesn't bubble, so a capture listener catches whichever descendant scrolls. A
    // callback ref rebinds it as a phone column shows and hides.
    const contentRef = useCallback((el: HTMLDivElement | null) => {
        cleanupRef.current?.();
        cleanupRef.current = null;
        if (!el) return;
        const onScroll = (e: Event) => {
            const target = e.target;
            if (!(target instanceof HTMLElement)) return;
            if (target.scrollHeight > target.clientHeight) setScrolled(target.scrollTop > 0);
        };
        el.addEventListener('scroll', onScroll, true);
        cleanupRef.current = () => el.removeEventListener('scroll', onScroll, true);
    }, []);

    if (isMobile && mobileColumn !== null && mobileColumn !== id) return null;

    const backHandler =
        onBack === 'sidebar' ? (sidebarMode === 'collapsible' ? () => setSidebarOpen(true) : null) : (onBack ?? null);

    const backButton = isMobile && backHandler ? <BackButton onClick={backHandler} /> : null;

    return (
        <div className={cn(WIDTH_CLASS[width], 'h-full flex flex-col overflow-hidden', className)}>
            {(toolbar || backButton) && (
                <div
                    className={cn(
                        'app-toolbar flex items-center app-gutter-x shrink-0 transition-colors duration-200',
                        toolbarBorder === 'always' || scrolled ? 'border-b-border' : 'border-b-transparent',
                    )}
                >
                    {backButton}
                    {toolbar}
                </div>
            )}
            <div ref={contentRef} className="flex-1 overflow-hidden">
                {children}
            </div>
        </div>
    );
}

type ColumnLayoutProps = {
    mobileColumn?: string;
    children: ReactNode;
};

function ColumnLayout({ mobileColumn, children }: ColumnLayoutProps) {
    const { isMobile } = useLayout();

    return (
        <ColumnContext.Provider value={{ mobileColumn: isMobile ? (mobileColumn ?? null) : null }}>
            <div className="flex flex-1 h-full overflow-hidden">{children}</div>
        </ColumnContext.Provider>
    );
}

export type { ColumnProps };
export { Column, ColumnLayout };
