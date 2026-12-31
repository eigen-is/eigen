// Team settings has one Save for the team's mail address, name, its default calendar's member access and its settings.
// The writes go one after another and say "Team settings saved" once; a refused write stops the ones after it and
// toasts only its error, and a retry sends them again. A taken address is not toasted, since the form shows it under
// its field. A name or address the form leaves out is not written. An alias is added or removed by a write of
// its own, which refreshes the settings, and only a taken one is left to the form to show.
import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import { teamOwnerId } from '@workspace/lib/types/owner';
import type { TeamAddress, TeamSettings } from '@workspace/lib/types/settings';
import { renderHook } from '../../../render-hook';
import { hasKey, installTransferHarness, toasts, trackingClient } from '../../../transfer-harness';

installTransferHarness();

const TEAM = 't'.repeat(32);
const OWNER = teamOwnerId(TEAM);
const SETTINGS: TeamSettings = { calendar: { enabled: true }, notifyMembers: false, memberOverrides: {} };

// Each write the hook sends, in order, and the one the server refuses.
const writes: string[] = [];
let refuse = '';
let refusal = { status: 403, value: 'Not allowed' };
const reply = (write: string) => {
    writes.push(write);
    return write === refuse
        ? { data: null, error: refusal, status: refusal.status }
        : { data: {}, error: null, status: 200 };
};

const realAuthClientModule = await import('../../../../core/auth/hooks/use-auth-client');
const { authClient } = realAuthClientModule;
mock.module('../../../../core/auth/hooks/use-auth-client', () => ({
    ...realAuthClientModule,
    authClient: {
        ...authClient,
        organization: {
            ...authClient.organization,
            updateTeam: async ({ data }: { data: { name: string } }) => {
                writes.push(`name ${data.name}`);
                return refuse === 'name'
                    ? { data: null, error: { status: 400, message: 'Name taken' } }
                    : { data: {}, error: null };
            },
        },
    },
}));
const realApiModule = await import('../../../../core/api');
mock.module('../../../../core/api', () => ({
    ...realApiModule,
    calendarApi: () => ({
        calendars: ({ calId }: { calId: string }) => ({ put: async () => reply(`share ${calId}`) }),
    }),
    teamApi: () => ({
        settings: { put: async () => reply('settings') },
        address: {
            put: async (body: TeamAddress | { add: string } | { remove: string }) => {
                if ('add' in body) return reply(`add ${body.add}`);
                return reply('remove' in body ? `remove ${body.remove}` : `address ${body.address}`);
            },
        },
    }),
}));
afterAll(() => {
    mock.module('../../../../core/auth/hooks/use-auth-client', () => realAuthClientModule);
    mock.module('../../../../core/api', () => realApiModule);
});

const { act } = await import('react');
const { isRefusal } = await import('../../../../core/api-error');
const { adminKeys } = await import('../../../../core/admin/hooks/keys');
const { calendarKeys } = await import('../../../../core/calendar/hooks/keys');
const { teamKeys } = await import('../../../../core/team/hooks/keys');
const { isTeamAddressTaken, useAddTeamAlias, useRemoveTeamAlias, useSaveTeamSettings } = await import(
    '../../../../core/team/hooks/use-team-settings'
);

beforeEach(() => {
    writes.length = 0;
    toasts.length = 0;
    refuse = '';
    refusal = { status: 403, value: 'Not allowed' };
});

test('the name, the share and the settings are written in order, refreshed, and saved once', async () => {
    const { queryClient, invalidated } = trackingClient();
    const { latest, unmount } = await renderHook(() => useSaveTeamSettings(TEAM, 'org-1'), queryClient);
    await act(async () => {
        await latest.mutateAsync({ name: 'Design', calendar: { id: 'cal-1', shares: null }, settings: SETTINGS });
    });
    await unmount();

    expect(writes).toEqual(['name Design', 'share cal-1', 'settings']);
    expect(toasts).toEqual(['success: Team settings saved']);
    for (const key of [adminKeys.teams('org-1'), calendarKeys.calendarList(OWNER), teamKeys.settings(TEAM)]) {
        expect(hasKey(invalidated, key)).toBe(true);
    }
});

test('a name and calendar left out are not written', async () => {
    const { latest, unmount } = await renderHook(
        () => useSaveTeamSettings(TEAM, 'org-1'),
        trackingClient().queryClient,
    );
    await act(async () => {
        await latest.mutateAsync({ settings: SETTINGS });
    });
    await unmount();

    expect(writes).toEqual(['settings']);
    expect(toasts).toEqual(['success: Team settings saved']);
});

test("a save refreshes the limits on the users page, which a team's overrides raise", async () => {
    const { queryClient, invalidated } = trackingClient();
    const { latest, unmount } = await renderHook(() => useSaveTeamSettings(TEAM, 'org-1'), queryClient);
    await act(async () => {
        await latest.mutateAsync({ settings: { ...SETTINGS, memberOverrides: { homeDataMaxMB: 200 } } });
    });
    await unmount();

    expect(hasKey(invalidated, adminKeys.usersUsage())).toBe(true);
});

test('a refused share stops the settings write and toasts only its error; a retry sends both again', async () => {
    refuse = 'share cal-1';
    const { latest, unmount } = await renderHook(
        () => useSaveTeamSettings(TEAM, 'org-1'),
        trackingClient().queryClient,
    );
    const save = { calendar: { id: 'cal-1', shares: null }, settings: SETTINGS };
    await act(async () => {
        await latest.mutateAsync(save).catch(() => {});
    });
    expect(writes).toEqual(['share cal-1']);
    expect(toasts).toEqual(['error: Not allowed']);

    refuse = '';
    toasts.length = 0;
    await act(async () => {
        await latest.mutateAsync(save);
    });
    await unmount();
    expect(writes).toEqual(['share cal-1', 'share cal-1', 'settings']);
    expect(toasts).toEqual(['success: Team settings saved']);
});

test('a refused rename stops the share and settings writes and toasts only its error, once', async () => {
    refuse = 'name';
    const { queryClient, invalidated } = trackingClient();
    const { latest, unmount } = await renderHook(() => useSaveTeamSettings(TEAM, 'org-1'), queryClient);
    let failure: unknown;
    await act(async () => {
        await latest
            .mutateAsync({ name: 'Design', calendar: { id: 'cal-1', shares: null }, settings: SETTINGS })
            .catch((error) => {
                failure = error;
            });
    });
    await unmount();

    expect(writes).toEqual(['name Design']);
    expect(isRefusal(failure)).toBe(true);
    expect(toasts).toEqual(['error: Name taken']);
    expect(hasKey(invalidated, teamKeys.settings(TEAM))).toBe(false);
});

test('the address goes first, before the name, the share and the settings', async () => {
    const { latest, unmount } = await renderHook(
        () => useSaveTeamSettings(TEAM, 'org-1'),
        trackingClient().queryClient,
    );
    await act(async () => {
        await latest.mutateAsync({
            address: { address: 'sales@test.eigen.is', mailbox: false, internalOnly: true },
            name: 'Design',
            calendar: { id: 'cal-1', shares: null },
            settings: SETTINGS,
        });
    });
    await unmount();

    expect(writes).toEqual(['address sales@test.eigen.is', 'name Design', 'share cal-1', 'settings']);
    expect(toasts).toEqual(['success: Team settings saved']);
});

test('a taken address stops the other writes and is not toasted', async () => {
    refuse = 'address sales@test.eigen.is';
    refusal = { status: 409, value: 'This address is already in use' };
    const { latest, unmount } = await renderHook(
        () => useSaveTeamSettings(TEAM, 'org-1'),
        trackingClient().queryClient,
    );
    let failure: unknown;
    await act(async () => {
        await latest
            .mutateAsync({
                address: { address: 'sales@test.eigen.is', mailbox: false, internalOnly: false },
                settings: SETTINGS,
            })
            .catch((error) => {
                failure = error;
            });
    });
    await unmount();

    expect(writes).toEqual(['address sales@test.eigen.is']);
    expect(isTeamAddressTaken(failure)).toBe(true);
    expect(toasts).toEqual([]);
});

test('a conflict on a write other than the address is toasted, not shown as a taken address', async () => {
    refuse = 'share cal-1';
    refusal = { status: 409, value: 'Changed elsewhere' };
    const { latest, unmount } = await renderHook(
        () => useSaveTeamSettings(TEAM, 'org-1'),
        trackingClient().queryClient,
    );
    let failure: unknown;
    await act(async () => {
        await latest
            .mutateAsync({
                address: { address: 'sales@test.eigen.is', mailbox: false, internalOnly: false },
                calendar: { id: 'cal-1', shares: null },
                settings: SETTINGS,
            })
            .catch((error) => {
                failure = error;
            });
    });
    await unmount();

    expect(writes).toEqual(['address sales@test.eigen.is', 'share cal-1']);
    expect(isTeamAddressTaken(failure)).toBe(false);
    expect(toasts).toEqual(['error: Changed elsewhere']);
});

test('an address refused for another reason is toasted', async () => {
    refuse = 'address null';
    const { latest, unmount } = await renderHook(
        () => useSaveTeamSettings(TEAM, 'org-1'),
        trackingClient().queryClient,
    );
    await act(async () => {
        await latest
            .mutateAsync({ address: { address: null, mailbox: false, internalOnly: false }, settings: SETTINGS })
            .catch(() => {});
    });
    await unmount();

    expect(writes).toEqual(['address null']);
    expect(toasts).toEqual(['error: Not allowed']);
});

const PRESS = 'press@test.eigen.is';

for (const [name, useChange] of [
    ['add', useAddTeamAlias],
    ['remove', useRemoveTeamAlias],
] as const) {
    test(`an alias is sent as ${name} alone, and the settings are read again`, async () => {
        const { queryClient, invalidated } = trackingClient();
        const { latest, unmount } = await renderHook(() => useChange(TEAM), queryClient);
        await act(async () => latest.mutateAsync(PRESS));
        await unmount();

        expect(writes).toEqual([`${name} ${PRESS}`]);
        expect(hasKey(invalidated, teamKeys.settings(TEAM))).toBe(true);
        expect(toasts).toEqual([]);
    });

    test(`an alias whose ${name} fails is toasted`, async () => {
        refuse = `${name} ${PRESS}`;
        const { latest, unmount } = await renderHook(() => useChange(TEAM), trackingClient().queryClient);
        await act(async () => {
            await latest.mutateAsync(PRESS).catch(() => {});
        });
        await unmount();

        expect(toasts).toEqual(['error: Not allowed']);
    });
}

test('an alias that is taken is not toasted', async () => {
    refuse = `add ${PRESS}`;
    refusal = { status: 409, value: 'This address is already in use' };
    const { latest, unmount } = await renderHook(() => useAddTeamAlias(TEAM), trackingClient().queryClient);
    let failure: unknown;
    await act(async () => {
        await latest.mutateAsync(PRESS).catch((error) => {
            failure = error;
        });
    });
    await unmount();

    expect(isTeamAddressTaken(failure)).toBe(true);
    expect(toasts).toEqual([]);
});
