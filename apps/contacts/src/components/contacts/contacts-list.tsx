// The contacts page's list of the address book, or of one label's contacts, and the toolbar above it: search,
// sort by first or last name, the import and export menu, and on a phone Create contact. A row opens its detail and
// has the shared contact menu on right-click. The user's own card can't be deleted. A team's member list reuses the
// toolbar with the search alone.

import { useAuth } from '@workspace/lib/auth';
import { useExportContacts } from '@workspace/lib/contacts';
import { usePublicConfig } from '@workspace/lib/public';
import type { Contact } from '@workspace/lib/types/contact';
import { contactAddress, contactFullName, contactPicture } from '@workspace/lib/types/contact';
import type { Label } from '@workspace/lib/types/label';
import { emailReference } from '@workspace/lib/types/owner';
import { cleanAddress } from '@workspace/lib/validation';
import { EXPORTING_CONTACTS_TITLE } from '@workspace/ui/components/contacts';
import { ProgressDialog } from '@workspace/ui/components/drive';
import {
    ChoiceMenuItems,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@workspace/ui/components/dropdown-menu';
import { EmptyState, useLayout } from '@workspace/ui/components/layout/app';
import { KebabTrigger, Toolbar, TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { SearchBar } from '@workspace/ui/components/search-bar/search-bar';
import { PersonList, UserItem } from '@workspace/ui/components/user';
import { ArrowUpDown, Download, Upload } from 'lucide-react';
import { useMemo } from 'react';
import { useContactMenu, withoutOwnCard } from './contact-menu';
import { CreateContactButton } from './create-contact-button';

// Defined once, so the list sorts the book again only when the book, the search or the sort order changes, and not on
// every click that redraws the page.
const byFirstName = (contact: Contact) => contact.firstName;
const byLastName = (contact: Contact) => contact.lastName;
const searchFieldsOf = (contact: Contact) => [contact.firstName, contact.lastName, ...contact.email.map(cleanAddress)];

export type ContactSort = 'firstName' | 'lastName';

const SORT_OPTIONS = [
    { value: 'firstName', label: 'First name' },
    { value: 'lastName', label: 'Last name' },
] as const;

type ContactsListToolbarProps = {
    searchQuery: string;
    onSearchChange: (query: string) => void;
    sortBy: ContactSort;
    // Without it there is no sort button: a team member has one display name.
    onSortChange?: (sort: ContactSort) => void;
    // Without it there is no import or export menu and no Create contact: team members are not cards this book owns.
    onImportClick?: () => void;
};

export function ContactsListToolbar({
    searchQuery,
    onSearchChange,
    sortBy,
    onSortChange,
    onImportClick,
}: ContactsListToolbarProps) {
    const { isMobile } = useLayout();
    const { exportContacts, isExporting } = useExportContacts();

    return (
        <Toolbar>
            <SearchBar
                placeholder="Search contacts..."
                value={searchQuery}
                onChange={onSearchChange}
                inputClassName="h-8 bg-background"
            />
            {onSortChange && (
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <TooltipButton icon={ArrowUpDown} tooltipText="Sort by" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                        <ChoiceMenuItems value={sortBy} options={SORT_OPTIONS} onChange={onSortChange} />
                    </DropdownMenuContent>
                </DropdownMenu>
            )}
            {onImportClick && (
                <DropdownMenu>
                    <KebabTrigger />
                    <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={onImportClick}>
                            <Upload className="h-4 w-4" /> Import contacts…
                        </DropdownMenuItem>
                        <DropdownMenuItem disabled={isExporting} onClick={() => void exportContacts()}>
                            <Download className="h-4 w-4" /> Export all contacts
                        </DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
            )}
            {isMobile && onImportClick && <CreateContactButton condensed />}
            <ProgressDialog open={isExporting} title={EXPORTING_CONTACTS_TITLE} />
        </Toolbar>
    );
}

type ContactsListProps = {
    contacts: readonly Contact[];
    filterType: string;
    filterId: string;
    searchQuery: string;
    sortBy: ContactSort;
    activeContactId?: string;
    labels: Label[];
    onEdit: (contact: Contact) => void;
    onDelete: (contacts: readonly Contact[]) => void;
    onToggleLabel: (contacts: readonly Contact[], labelId: string) => void;
    onRowClick: (contactId: string) => void;
};

export function ContactsList({
    contacts,
    filterType,
    filterId,
    searchQuery,
    sortBy,
    activeContactId,
    labels,
    onEdit,
    onDelete,
    onToggleLabel,
    onRowClick,
}: ContactsListProps) {
    const contactMenu = useContactMenu();
    const { user } = useAuth();
    const mailDomain = usePublicConfig().data?.mailDomain;

    const filteredContacts = useMemo(() => {
        if (filterType === 'label' && filterId !== 'all') {
            return contacts.filter((contact) => contact.labels?.includes(filterId));
        }
        return contacts;
    }, [contacts, filterType, filterId]);

    return (
        <>
            <PersonList
                items={filteredContacts}
                searchQuery={searchQuery}
                activeId={activeContactId}
                getId={(c) => c.id}
                getName={sortBy === 'firstName' ? byFirstName : byLastName}
                getSearchFields={searchFieldsOf}
                onRowClick={onRowClick}
                dragType="contact"
                emptyState={<EmptyState message="No contacts found" />}
                renderPerson={(contact) => {
                    const address = contactAddress(contact, mailDomain);
                    return (
                        <UserItem
                            reference={emailReference(address)}
                            name={contactFullName(contact)}
                            avatar={contactPicture(contact, mailDomain)}
                            email={address}
                            className="flex-1"
                        />
                    );
                }}
                onDelete={(selected) => {
                    if (withoutOwnCard(selected, user).length > 0) onDelete(selected);
                }}
                renderMenuItems={(contextItems, close) =>
                    // Print copies the open detail pane, so the list has none.
                    contactMenu.renderItems(contextItems, close, {
                        labels,
                        onEdit,
                        onDelete,
                        onToggleLabel,
                        showExport: true,
                    })
                }
            />
            {contactMenu.dialogs}
        </>
    );
}
