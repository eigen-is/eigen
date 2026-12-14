// The contact menu rows that the list's context menu and the detail pane's kebab share, such as Send email, Start chat,
// labels, Export and Delete, and the dialogs those rows open. Delete leaves out the user's own card, the one linked to
// their account, on every contact surface that offers it (isOwnCard); mail and chat also leave out a copy of that card
// that carries their address.

import { useAuth } from '@workspace/lib/auth';
import { useStartChatWith } from '@workspace/lib/chat';
import { useExportContacts } from '@workspace/lib/contacts';
import { useOpenWriteEmailTo } from '@workspace/lib/mail';
import { useHasMailbox, usePublicConfig } from '@workspace/lib/public';
import type { AuthUser } from '@workspace/lib/types/auth';
import type { Contact } from '@workspace/lib/types/contact';
import { contactAddress, contactFullName } from '@workspace/lib/types/contact';
import type { Label } from '@workspace/lib/types/label';
import { emailReference } from '@workspace/lib/types/owner';
import { cleanAddress } from '@workspace/lib/validation';
import { ChatCreateWizard } from '@workspace/ui/components/chat';
import { EXPORTING_CONTACTS_TITLE } from '@workspace/ui/components/contacts';
import { MenuSections } from '@workspace/ui/components/context-menu';
import { ProgressDialog } from '@workspace/ui/components/drive';
import { DropdownMenuItem } from '@workspace/ui/components/dropdown-menu';
import { LabelAssignSubMenu } from '@workspace/ui/components/labels';
import { useDialogValue } from '@workspace/ui/hooks/use-dialog-value';
import { printDocument } from '@workspace/ui/lib/print-element';
import { Download, Mail, MessageSquare, Pencil, Printer, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';

// The card linked to the user's account by its X-EIGEN-ID, the one card the server refuses to delete.
export function isOwnCard(contact: Contact, user: AuthUser | null): boolean {
    return user !== null && contact.eigenId === user.id;
}

// What a selection's Delete acts on: the user's own card stays out, and the confirm says so.
export function withoutOwnCard(contacts: readonly Contact[], user: AuthUser | null): Contact[] {
    return contacts.filter((contact) => !isOwnCard(contact, user));
}

// Mail and chat skip a card that reaches the user: their own, or a copy of it that carries their account email.
export function reachesYou(contact: Contact, user: AuthUser | null): boolean {
    if (isOwnCard(contact, user)) return true;
    const myEmail = cleanAddress(user?.email ?? '');
    return myEmail.length > 0 && contact.email.some((email) => cleanAddress(email) === myEmail);
}

type ContactMenuActions = {
    labels?: Label[];
    onEdit?: (contact: Contact) => void;
    onDelete?: (contacts: readonly Contact[]) => void;
    onToggleLabel?: (contacts: readonly Contact[], labelId: string) => void;
    // Print clones the on-screen [data-document] detail pane, so it belongs only where one contact's detail shows: the
    // detail kebab, never the list.
    showPrint?: boolean;
    // Export asks the server for these cards by id, so it belongs only where the cards are stored ones, never on a team
    // member's card, whose id is the member's reference.
    showExport?: boolean;
};

// The caller mounts `dialogs` outside the menu content, which unmounts when the menu closes.
export function useContactMenu(): {
    renderItems: (contacts: readonly Contact[], close: () => void, actions?: ContactMenuActions) => ReactNode;
    dialogs: ReactNode;
} {
    const openWriteEmailTo = useOpenWriteEmailTo();
    const hasMailbox = useHasMailbox();
    const mailDomain = usePublicConfig().data?.mailDomain;
    const startChatWith = useStartChatWith();
    const { exportContacts, isExporting } = useExportContacts();
    const { user } = useAuth();
    const chatWizard = useDialogValue<{ email: string; name: string }[]>();

    const startChat = async (email: string, name: string) => {
        const result = await startChatWith(email);
        if (result !== 'opened') chatWizard.openDialog([{ email: result.email, name }]);
    };

    const renderItems = (
        contacts: readonly Contact[],
        close: () => void,
        { labels = [], onEdit, onDelete, onToggleLabel, showPrint, showExport }: ContactMenuActions = {},
    ): ReactNode => {
        const single = contacts.length === 1 ? contacts[0] : undefined;
        const deletable = withoutOwnCard(contacts, user);
        const reachable = contacts
            .filter((contact) => !reachesYou(contact, user))
            .map((contact) => ({ email: contactAddress(contact, mailDomain), name: contactFullName(contact) }))
            .filter((person) => emailReference(person.email));
        const canReach = reachable.length > 0;
        const canMail = canReach && hasMailbox;
        const canExport = !!showExport && contacts.length > 0;

        const labelIds = labels.map((label) => label.id);
        const assignedToAll = labelIds.filter((id) => contacts.every((contact) => (contact.labels ?? []).includes(id)));
        const assignedToSome = labelIds.filter(
            (id) => !assignedToAll.includes(id) && contacts.some((contact) => (contact.labels ?? []).includes(id)),
        );

        return (
            <MenuSections
                open={
                    canReach && (
                        <>
                            {canMail && (
                                <DropdownMenuItem
                                    onClick={() => {
                                        openWriteEmailTo(reachable.map((person) => person.email));
                                        close();
                                    }}
                                >
                                    <Mail className="h-4 w-4" />
                                    {reachable.length === 1
                                        ? 'Send email'
                                        : `Send email to ${reachable.length} contacts`}
                                </DropdownMenuItem>
                            )}
                            <DropdownMenuItem
                                onClick={() => {
                                    if (reachable.length === 1) {
                                        void startChat(reachable[0].email, reachable[0].name);
                                    } else {
                                        chatWizard.openDialog(reachable);
                                    }
                                    close();
                                }}
                            >
                                <MessageSquare className="h-4 w-4" />
                                {reachable.length === 1 ? 'Start chat' : `Start chat with ${reachable.length} contacts`}
                            </DropdownMenuItem>
                        </>
                    )
                }
                create={
                    single &&
                    onEdit && (
                        <DropdownMenuItem
                            onClick={() => {
                                onEdit(single);
                                close();
                            }}
                        >
                            <Pencil className="h-4 w-4" /> Edit
                        </DropdownMenuItem>
                    )
                }
                organize={
                    onToggleLabel &&
                    labels.length > 0 &&
                    contacts.length > 0 && (
                        <LabelAssignSubMenu
                            labels={labels}
                            assignedLabelIds={assignedToAll}
                            partialLabelIds={assignedToSome}
                            onToggleLabel={(labelId) => onToggleLabel(contacts, labelId)}
                        />
                    )
                }
                output={
                    <>
                        {canExport && (
                            <DropdownMenuItem
                                disabled={isExporting}
                                onClick={() => {
                                    void exportContacts(contacts.map((contact) => contact.id));
                                    close();
                                }}
                            >
                                <Download className="h-4 w-4" />
                                {contacts.length === 1 ? 'Export vCard' : `Export ${contacts.length} vCards`}
                            </DropdownMenuItem>
                        )}
                        {single && showPrint && (
                            <DropdownMenuItem
                                onClick={() => {
                                    printDocument();
                                    close();
                                }}
                            >
                                <Printer className="h-4 w-4" /> Print
                            </DropdownMenuItem>
                        )}
                    </>
                }
                destructive={
                    onDelete &&
                    deletable.length > 0 && (
                        <DropdownMenuItem
                            variant="destructive"
                            onClick={() => {
                                onDelete(contacts);
                                close();
                            }}
                        >
                            <Trash2 className="h-4 w-4" />
                            {deletable.length === 1 ? 'Delete' : `Delete ${deletable.length} contacts`}
                        </DropdownMenuItem>
                    )
                }
            />
        );
    };

    const dialogs = (
        <>
            <ChatCreateWizard
                open={chatWizard.open}
                onOpenChange={chatWizard.setOpen}
                initialPeople={chatWizard.value}
            />
            <ProgressDialog open={isExporting} title={EXPORTING_CONTACTS_TITLE} />
        </>
    );

    return { renderItems, dialogs };
}
