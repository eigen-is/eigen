// What the page around a component tells it when nothing special goes on: a desktop, no document open and a sidebar that
// is there but closed. A test spreads it into the LayoutContext it renders and sets what it is about, such as a phone.

import type { ContextType } from 'react';
import type { LayoutContext } from '../components/layout/app/layout-context';

export const LAYOUT: ContextType<typeof LayoutContext> = {
    appName: '',
    setAppName: () => {},
    documentTitle: '',
    setDocumentTitle: () => {},
    documentPeople: null,
    setDocumentPeople: () => {},
    sidebarOpen: false,
    setSidebarOpen: () => {},
    sidebarColumnShown: false,
    sidebarMode: 'collapsible',
    sidebarHidden: false,
    setSidebarHidden: () => {},
    isMobile: false,
    isTablet: false,
};
