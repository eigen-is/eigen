// A user's view of a Drive listing, list or grid and its sort, kept in their settings so it follows them to every
// device. A copy in this browser draws the listing before the settings load. The files of a chat keep a view apart from
// Drive's, and open as a grid with the newest first.

import type {
    DriveSortDir,
    DriveSortKey,
    DriveViewMode,
    DriveViewPreferences,
    DriveViewSetting,
} from '@workspace/lib/types/drive-view';
import { DRIVE_SORT_KEYS } from '@workspace/lib/types/drive-view';
import type { SettingWithCopy } from '../../space/hooks/use-setting-with-copy';
import { useSettingWithCopy } from '../../space/hooks/use-setting-with-copy';

const DEFAULTS: Record<DriveViewSetting, DriveViewPreferences> = {
    driveView: { mode: 'list', sortKey: 'name', sortDir: 'asc' },
    chatFilesView: { mode: 'grid', sortKey: 'modified', sortDir: 'desc' },
};

const viewSetting = (key: DriveViewSetting, copyName: string): SettingWithCopy<DriveViewPreferences> => ({
    copyKey: (ownerId) => `${copyName}:${ownerId || 'anon'}`,
    read: ({ [key]: view }) => view && { ...DEFAULTS[key], ...view },
    patch: (view) => ({ [key]: view }),
    parse: (copy) => {
        try {
            const v = JSON.parse(copy);
            return {
                mode: v.mode === 'grid' ? 'grid' : 'list',
                sortKey: DRIVE_SORT_KEYS.find((key) => key === v.sortKey) ?? 'name',
                sortDir: v.sortDir === 'desc' ? 'desc' : 'asc',
            };
        } catch {
            return undefined;
        }
    },
    serialize: (prefs) => JSON.stringify(prefs),
});

// Built once, since the hook keys its read of the copy on the setting.
const VIEW_SETTINGS: Record<DriveViewSetting, SettingWithCopy<DriveViewPreferences>> = {
    driveView: viewSetting('driveView', 'eigen-drive-view'),
    chatFilesView: viewSetting('chatFilesView', 'eigen-chat-files-view'),
};

export function useDriveViewPreferences(setting: DriveViewSetting = 'driveView'): DriveViewPreferences & {
    setMode: (mode: DriveViewMode) => void;
    setSort: (sortKey: DriveSortKey, sortDir: DriveSortDir) => void;
} {
    const { value, save } = useSettingWithCopy(VIEW_SETTINGS[setting]);
    const prefs = value ?? DEFAULTS[setting];
    const apply = (next: DriveViewPreferences) => {
        if (next.mode === prefs.mode && next.sortKey === prefs.sortKey && next.sortDir === prefs.sortDir) return;
        save(next);
    };
    return {
        mode: prefs.mode,
        sortKey: prefs.sortKey,
        sortDir: prefs.sortDir,
        setMode: (mode) => apply({ ...prefs, mode }),
        setSort: (sortKey, sortDir) => apply({ ...prefs, sortKey, sortDir }),
    };
}
