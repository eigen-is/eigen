// The layout state every app shell shares, such as the app's name, the document title and whether the sidebar is
// open or the screen is a phone. Components read it with useLayout.

import { createContext, useContext } from 'react';
import type { DocumentPeople } from '../../collab/use-follow';

type LayoutContextType = {
    appName: string;
    setAppName: (name: string) => void;
    documentTitle: string;
    setDocumentTitle: (title: string) => void;
    // The others in the open document and whom you follow, for the top bar's pictures. Null without an open document.
    documentPeople: DocumentPeople | null;
    setDocumentPeople: (people: DocumentPeople | null) => void;
    sidebarOpen: boolean;
    setSidebarOpen: (open: boolean) => void;
    // True while the mobile sidebar column has taken over the viewport — the one
    // source both AppShell (<main> hide) and SidebarContainer (show) read.
    sidebarColumnShown: boolean;
    sidebarMode: 'collapsible' | 'none';
    sidebarHidden: boolean;
    setSidebarHidden: (hidden: boolean) => void;
    isMobile: boolean;
    isTablet: boolean;
};

export const LayoutContext = createContext<LayoutContextType>({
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
});

export function useLayout() {
    return useContext(LayoutContext);
}

export function useApp() {
    const { appName, setAppName } = useLayout();
    return { appName, setAppName };
}
