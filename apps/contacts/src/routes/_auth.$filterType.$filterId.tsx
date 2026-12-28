// The contacts page: the address book, a label or a team's members as a list, filtered by the URL's filterType and
// filterId. The contact the URL's contactId names opens its detail beside the list, and one that is gone says so
// there, once the list has loaded to tell. The page also hosts the delete confirmation and the import picker its list and detail share, and sends a
// delete or a label change of any selection as one request.

import { createFileRoute, Navigate, useNavigate } from '@tanstack/react-router';
import { useAuth } from '@workspace/lib/auth';
import {
    useContacts,
    useDeleteContacts,
    useImportContacts,
    useImportContactsFile,
    useLabels,
    useSetContactLabel,
} from '@workspace/lib/contacts';
import { useMyTeams } from '@workspace/lib/home';
import type { Contact } from '@workspace/lib/types/contact';
import { contactFullName } from '@workspace/lib/types/contact';
import { isVCardFile, VCARD_ACCEPT } from '@workspace/lib/types/file-kinds';
import { ConfirmDialog } from '@workspace/ui/components/confirm-dialog';
import { IMPORTING_CONTACTS_TITLE } from '@workspace/ui/components/contacts';
import { FileImportPicker } from '@workspace/ui/components/drive';
import { LabelFilterHeader } from '@workspace/ui/components/labels';
import { EmptyState, ListDetailLayout, LoadErrorState, LoadingState } from '@workspace/ui/components/layout/app';
import { useDetailHistory } from '@workspace/ui/hooks/use-detail-history';
import { useDialogValue } from '@workspace/ui/hooks/use-dialog-value';
import { useState } from 'react';
import { ContactDetail, ContactDetailToolbar } from '../components/contacts/contact-detail';
import { withoutOwnCard } from '../components/contacts/contact-menu';
import { ContactsList, ContactsListToolbar } from '../components/contacts/contacts-list';
import { TeamMemberDetail, TeamMemberDetailToolbar } from '../components/contacts/team-member-detail';
import { TeamMemberList } from '../components/contacts/team-member-list';

type ContactsSearchParams = {
    contactId?: string;
};

export const Route = createFileRoute('/_auth/$filterType/$filterId')({
    component: ContactsRoute,
    validateSearch: (search: Record<string, unknown>): ContactsSearchParams => {
        const contactId = typeof search.contactId === 'string' ? search.contactId : undefined;
        return { contactId };
    },
});

function ContactsRoute() {
    const { filterType, filterId } = Route.useParams();
    const { contactId } = Route.useSearch();
    const navigate = useNavigate();

    const [searchQuery, setSearchQuery] = useState('');
    const [sortBy, setSortBy] = useState<'firstName' | 'lastName'>('firstName');

    const { data: contacts, error: contactsError } = useContacts();
    const { data: labels = [], isSuccess: labelsLoaded } = useLabels();
    const { data: myTeams, error: teamsError } = useMyTeams();
    const deleteContacts = useDeleteContacts();
    const setContactLabel = useSetContactLabel();
    const importMutation = useImportContacts();
    const importFileMutation = useImportContactsFile();

    const [importOpen, setImportOpen] = useState(false);
    const { user } = useAuth();
    const deleteDialog = useDialogValue<readonly Contact[]>();
    // A delete opens on the whole selection; the user's own card stays out of it, and the confirm says so.
    const deleteTargets = deleteDialog.value && withoutOwnCard(deleteDialog.value, user);
    const keepsOwnCard = deleteTargets?.length !== deleteDialog.value?.length;

    const detail = useDetailHistory<string>(contactId !== undefined, (next, { replace, state }) =>
        navigate({
            to: Route.fullPath,
            params: { filterType, filterId },
            search: (prev) => ({ ...prev, contactId: next }),
            replace,
            state,
        }),
    );

    // The open contact closes at once when it goes, as its row leaves the list before the server answers.
    const handleConfirmDelete = async (targets: readonly Contact[]) => {
        if (targets.some((c) => c.id === contactId)) detail.close();
        await deleteContacts.mutateAsync({ ids: targets.map((c) => c.id) });
    };

    const handleToggleLabel = (selectedContacts: readonly Contact[], labelId: string) => {
        const allHaveLabel = selectedContacts.every((c) => (c.labels ?? []).includes(labelId));
        setContactLabel.mutate({ ids: selectedContacts.map((c) => c.id), labelId, labeled: !allHaveLabel });
    };

    const contact = contacts?.find((c) => c.id === contactId);

    const listToolbar = (
        <ContactsListToolbar
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            onSortChange={filterType === 'team' ? undefined : setSortBy}
            onImportClick={filterType === 'team' ? undefined : () => setImportOpen(true)}
        />
    );

    const detailToolbar = contact ? (
        <ContactDetailToolbar
            contact={contact}
            filterType={filterType}
            filterId={filterId}
            labels={labels}
            onToggleLabel={handleToggleLabel}
            onDeleteClick={() => deleteDialog.openDialog([contact])}
        />
    ) : null;

    if (filterType === 'team') {
        const activeTeam = myTeams?.find((t) => t.id === filterId);
        const activeMember = activeTeam?.members.find((m) => m.ref === contactId);

        return (
            <ListDetailLayout
                listToolbar={listToolbar}
                detail={
                    contactId &&
                    (activeMember ? (
                        <TeamMemberDetail member={activeMember} />
                    ) : myTeams ? (
                        <EmptyState message="Member not found" />
                    ) : (
                        !teamsError && <LoadingState />
                    ))
                }
                detailToolbar={activeMember && <TeamMemberDetailToolbar member={activeMember} />}
                onClose={detail.close}
            >
                {!myTeams ? (
                    teamsError ? (
                        <LoadErrorState what="this team" error={teamsError} />
                    ) : (
                        <LoadingState />
                    )
                ) : (
                    <TeamMemberList
                        members={activeTeam?.members ?? []}
                        activeMemberRef={contactId}
                        searchQuery={searchQuery}
                        onRowClick={detail.open}
                    />
                )}
            </ListDetailLayout>
        );
    }

    // A label deleted here or elsewhere leaves its page with nothing to show.
    if (filterType === 'label' && labelsLoaded && !labels.some((label) => label.id === filterId)) {
        return <Navigate to={Route.fullPath} params={{ filterType: 'book', filterId: 'all' }} replace />;
    }

    return (
        <>
            <ListDetailLayout
                listToolbar={listToolbar}
                detail={
                    contactId &&
                    (contact ? (
                        <ContactDetail contact={contact} />
                    ) : contacts ? (
                        <EmptyState message="Contact not found" />
                    ) : (
                        !contactsError && <LoadingState />
                    ))
                }
                detailToolbar={detailToolbar}
                onClose={detail.close}
            >
                {filterType === 'label' && <LabelFilterHeader labels={labels} labelId={filterId} />}
                <ContactsList
                    filterType={filterType}
                    filterId={filterId}
                    searchQuery={searchQuery}
                    sortBy={sortBy}
                    activeContactId={contactId}
                    labels={labels}
                    onRowClick={detail.open}
                    onEdit={(contact) => {
                        navigate({
                            to: '/edit/$filterType/$filterId',
                            params: { filterType, filterId },
                            search: { contactId: contact.id },
                        });
                    }}
                    onDelete={deleteDialog.openDialog}
                    onToggleLabel={handleToggleLabel}
                />
            </ListDetailLayout>

            {deleteTargets && (
                <ConfirmDialog
                    open={deleteDialog.open}
                    onOpenChange={deleteDialog.setOpen}
                    title={deleteTargets.length === 1 ? 'Delete contact' : `Delete ${deleteTargets.length} contacts`}
                    description={
                        <>
                            Delete{' '}
                            {deleteTargets.length > 1 ? (
                                `${deleteTargets.length} contacts`
                            ) : (
                                <strong>{contactFullName(deleteTargets[0])}</strong>
                            )}
                            ?{keepsOwnCard && ' Your own card stays.'} This cannot be undone.
                        </>
                    }
                    onConfirm={() => handleConfirmDelete(deleteTargets)}
                    confirmText="Delete"
                    destructive
                />
            )}

            <FileImportPicker
                open={importOpen}
                onOpenChange={setImportOpen}
                title="Import contacts"
                accept={VCARD_ACCEPT}
                canPick={(item) => isVCardFile(item.mimeType, item.name)}
                onDeviceFile={(file) => importMutation.mutate(file)}
                onDrivePick={(item) =>
                    importFileMutation.mutate({
                        drive: { sourceOwnerId: item.ownerId, sourceMountId: item.mountId, sourcePathId: item.id },
                    })
                }
                pending={importMutation.isPending || importFileMutation.isPending}
                progressTitle={IMPORTING_CONTACTS_TITLE}
            />
        </>
    );
}
