// The contact hooks: the list, the user's own card, adding and updating a card, the avatar upload, and the delete and
// label changes that take a whole selection in one request. An update that meets a 412 because the card changed
// elsewhere reloads the list and says so in its own toast. The Contacts app calls them, and so do other readers of the
// address book, such as the contact suggestions and the profile editor.

import type { QueryClient } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { contactsApi, getContactsAvatarUploadUrl } from '@workspace/lib/api';
import { useAuth, useIsGuest } from '@workspace/lib/auth';
import { inTurns, reportFailed } from '@workspace/lib/bulk';
import { MAX_BULK_CONTACT_IDS } from '@workspace/lib/constants/contact';
import { STALE_TIME } from '@workspace/lib/constants/stale-time';
import type { Contact, CreateContactInput, UpdateContactInput } from '@workspace/lib/types/contact';
import { toast } from 'sonner';
import { AppError, onEtagWriteError, onMutationError } from '../../api-error';
import { contactKeys, invalidateContactList, invalidateContactsChanged } from './keys';

const CONTACTS = { one: 'The contact', many: 'contacts' };

export function useContacts() {
    const { user } = useAuth();
    const isGuest = useIsGuest();
    const ownerId = user?.id ?? '';

    return useQuery({
        queryKey: contactKeys.lists(ownerId),
        queryFn: async ({ signal }) => {
            const response = await contactsApi({ ownerId }).contacts.get({ fetch: { signal } });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        staleTime: STALE_TIME.FIVE_MINUTES,
        enabled: !!ownerId && !isGuest,
    });
}

export function useAddContact() {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const ownerId = user?.id ?? '';

    return useMutation({
        mutationFn: async (newContact: CreateContactInput) => {
            const response = await contactsApi({ ownerId }).contacts.post(newContact);
            if (response.error) throw new AppError(response);
            return response.data;
        },
        onSuccess: () => invalidateContactList(queryClient, ownerId),
        onError: onMutationError,
    });
}

export function useUpdateContact() {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const ownerId = user?.id ?? '';

    return useMutation({
        mutationFn: (contact: UpdateContactInput & { id: string }) => putContact(ownerId, contact),
        onSuccess: () => invalidateContactList(queryClient, ownerId),
        onError: onStaleUpdate(queryClient, ownerId),
    });
}

// The user's own card, saved from Personal info, which then leaves the page: the result shows nowhere, so it toasts.
export function useUpdateProfile() {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const ownerId = user?.id ?? '';

    return useMutation({
        mutationFn: (contact: UpdateContactInput & { id: string }) => putContact(ownerId, contact),
        onSuccess: () => {
            invalidateContactList(queryClient, ownerId);
            toast.success('Profile saved');
        },
        onError: onStaleUpdate(queryClient, ownerId),
    });
}

// A delete or a label change patches the cached list before it sends, and once it is answered, right or wrong, the list
// refetches from the server. The cards it could not change come back with that refetch, and one toast counts them.
export function useDeleteContacts() {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const ownerId = user?.id ?? '';

    return useMutation({
        mutationKey: contactKeys.owner(ownerId),
        mutationFn: ({ ids }: { ids: readonly string[] }) =>
            inTurns(ids, MAX_BULK_CONTACT_IDS, async (turn) => {
                const response = await contactsApi({ ownerId }).contacts.delete.post({ ids: turn });
                if (response.error) throw new AppError(response);
                return response.data;
            }),
        onMutate: ({ ids }) => cancelListAndPatch(queryClient, ownerId, ids, () => undefined),
        onSuccess: reportFailed(CONTACTS, 'deleted'),
        onSettled: () => invalidateContactsChanged(queryClient, ownerId),
        onError: onMutationError,
    });
}

export function useSetContactLabel() {
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const ownerId = user?.id ?? '';

    return useMutation({
        mutationKey: contactKeys.owner(ownerId),
        mutationFn: ({ ids, labelId, labeled }: { ids: readonly string[]; labelId: string; labeled: boolean }) =>
            inTurns(ids, MAX_BULK_CONTACT_IDS, async (turn) => {
                const response = await contactsApi({ ownerId }).contacts.labels.put({ ids: turn, labelId, labeled });
                if (response.error) throw new AppError(response);
                return response.data;
            }),
        onMutate: ({ ids, labelId, labeled }) =>
            cancelListAndPatch(queryClient, ownerId, ids, (contact) => {
                const labels = contact.labels ?? [];
                if (labels.includes(labelId) === labeled) return contact;
                return { ...contact, labels: labeled ? [...labels, labelId] : labels.filter((id) => id !== labelId) };
            }),
        onSuccess: reportFailed(CONTACTS, 'changed'),
        onSettled: () => invalidateContactsChanged(queryClient, ownerId),
        onError: onMutationError,
    });
}

export function useMeContact() {
    const { user } = useAuth();
    const isGuest = useIsGuest();
    const ownerId = user?.id ?? '';

    return useQuery({
        queryKey: contactKeys.me(ownerId),
        queryFn: async ({ signal }) => {
            const response = await contactsApi({ ownerId }).me.get({ fetch: { signal } });
            if (response.error) throw new AppError(response);
            return response.data;
        },
        enabled: !!ownerId && !isGuest,
        staleTime: STALE_TIME.FIVE_MINUTES,
    });
}

export function useUploadContactAvatar() {
    const { user } = useAuth();
    const ownerId = user?.id ?? '';

    return useMutation({
        // Eden Treaty serializes bodies as JSON, so this multipart upload is a raw fetch. It returns the avatar's path.
        mutationFn: async (file: File): Promise<string> => {
            const formData = new FormData();
            formData.append('file', file);
            const res = await fetch(getContactsAvatarUploadUrl(ownerId), {
                method: 'POST',
                body: formData,
                credentials: 'include',
            });
            if (!res.ok) {
                throw new AppError({ status: res.status, error: { status: res.status, value: await res.text() } });
            }
            return await res.text();
        },
        onError: onMutationError,
    });
}

async function putContact(ownerId: string, { id, ...data }: UpdateContactInput & { id: string }) {
    const response = await contactsApi({ ownerId }).contacts({ id }).put(data);
    if (response.error) throw new AppError(response);
    return response.data;
}

// An update echoes the etag its form holds, and a 412 means the card changed elsewhere first.
function onStaleUpdate(queryClient: QueryClient, ownerId: string) {
    return (error: unknown) =>
        onEtagWriteError(
            error,
            'This contact changed elsewhere. What you typed is still here. Check it and save again.',
            () => invalidateContactList(queryClient, ownerId),
        );
}

// A list answer that lands after the patch would undo it, so a fetch with data is cancelled first; a first load keeps
// loading, since a cancelled first load never restarts. A card the patch returns undefined for leaves the list, and a
// list that doesn't change isn't set, since set data counts as fresh and would drop a refetch that was due.
async function cancelListAndPatch(
    queryClient: QueryClient,
    ownerId: string,
    ids: readonly string[],
    patch: (contact: Contact) => Contact | undefined,
): Promise<void> {
    const queryKey = contactKeys.lists(ownerId);
    await queryClient.cancelQueries({ queryKey, predicate: (query) => query.state.data !== undefined });
    const named = new Set(ids);
    queryClient.setQueryData<Contact[]>(queryKey, (contacts) => {
        if (!contacts) return undefined;
        const next = contacts.flatMap((contact) => (named.has(contact.id) ? (patch(contact) ?? []) : contact));
        return next.length === contacts.length && next.every((contact, i) => contact === contacts[i])
            ? undefined
            : next;
    });
}
