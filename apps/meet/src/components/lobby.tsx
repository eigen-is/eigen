// "Ready to join?", the screen a call's link opens: your own picture and devices at the left, the call and the button
// to join it at the right. Nobody in the call sees you here. The microphone and the camera are the call session's own,
// so you join with them as you set them here.

import { useAuth } from '@workspace/lib/auth';
import { Column, ColumnLayout } from '@workspace/ui/components/layout/app';
import { useState } from 'react';
import type { CallSession, CallSnapshot } from '../lib/call-session';
import { readVisitor } from '../lib/visitor';
import { CameraPreview } from './camera-preview';
import { DeviceMenus } from './device-menus';
import { JoinPanel } from './join-panel';

export function Lobby({ session, call }: { session: CallSession; call: CallSnapshot }) {
    const { user } = useAuth();
    const [visitorName, setVisitorName] = useState(() => readVisitor()?.name ?? '');

    return (
        <ColumnLayout>
            <Column id="lobby" width="flex">
                <div className="h-full overflow-y-auto">
                    <div className="app-gutter flex min-h-full flex-col items-center justify-center gap-8 lg:flex-row lg:gap-16">
                        <div className="flex w-full max-w-3xl flex-col gap-4 lg:flex-1">
                            <CameraPreview name={user ? user.name : visitorName} session={session} call={call} />
                            <DeviceMenus session={session} call={call} />
                        </div>
                        <JoinPanel
                            call={call}
                            visitorName={user ? undefined : { value: visitorName, onChange: setVisitorName }}
                            onJoin={(options) => session.join(options)}
                        />
                    </div>
                </div>
            </Column>
        </ColumnLayout>
    );
}
