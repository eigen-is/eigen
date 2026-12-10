// The one Save of the admin's Server settings page, whose drafts span two routes: the organization's name and the
// server settings, the default S3 storage among them. It writes the parts that changed one after the other, so a
// refused write stops the rest and a retry sends only what is still a draft, and it waits for the refetch of what
// they changed, so the page clears its draft onto the saved values. The page stays where it is, but a save of many
// sections shows nowhere at once, so one toast says it saved.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { settingsApi } from '@workspace/lib/api';
import { toast } from 'sonner';
import { invalidateTeamLists } from '../../admin';
import { AppError, onMutationError } from '../../api-error';
import { invalidatePublicConfig } from '../../public/hooks/keys';
import { invalidateServerSettings } from './keys';

type ServerSettingsPageSave = {
    orgName?: string;
    settings?: Parameters<typeof settingsApi.server.put>[0];
};

export function useSaveServerSettingsPage(organizationId: string) {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async ({ orgName, settings }: ServerSettingsPageSave) => {
            if (orgName !== undefined) {
                const res = await settingsApi.organization.put({ name: orgName });
                if (res.error) throw new AppError(res);
                // The name rides out on the public config, which every app reads; the default team is renamed with it.
                invalidateTeamLists(queryClient, organizationId);
                await invalidatePublicConfig(queryClient);
            }
            if (!settings) return null;
            const res = await settingsApi.server.put(settings);
            if (res.error) throw new AppError(res);
            await invalidateServerSettings(queryClient);
            return res.data;
        },
        onSuccess: () => toast.success('Settings saved'),
        onError: onMutationError,
    });
}
