// The menus under your picture on "Ready to join?", one per kind of device, such as the microphone. A pick counts at once,
// also for the picture above them. In the call the same choices are under More.

import { OptionSelect } from '@workspace/ui/components/option-select';
import type { CallSession, CallSnapshot } from '../lib/call-session';
import { useCallDevices } from '../lib/use-call-devices';

export function DeviceMenus({ session, call }: { session: CallSession; call: CallSnapshot }) {
    return (
        <div className="flex flex-col gap-2 sm:flex-row">
            {useCallDevices(session, call).map(({ label, used, options, pick }) => (
                <OptionSelect
                    key={label}
                    aria-label={label}
                    placeholder={label}
                    className="w-full min-w-0 sm:flex-1"
                    disabled={options.length === 0}
                    value={used}
                    options={options}
                    onChange={pick}
                />
            ))}
        </div>
    );
}
