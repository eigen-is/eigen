// A guest home belongs to someone from outside who signs in to see what was shared with them. It has
// only a drive, for the things shared with the guest, and notifications. It counts no storage,
// because everything in it belongs to the people who shared it.

import { getGuestHomePath } from '../config/paths';
import { Drive } from '../drive';
import { NotificationCenter } from '../notification-center/notification-center';
import type { User } from '../user';
import type { HomeSettings } from './home';
import { Home } from './home';

export class GuestHome extends Home {
    public override readonly settings = this.settingsStore<HomeSettings>({});

    public constructor(user: User, onClosed?: () => void) {
        super(user, getGuestHomePath(user.id), onClosed);
        this._drive = new Drive(this);
        this._notifications = new NotificationCenter(this);
    }

    public override get countsStorage(): boolean {
        return false;
    }
}
