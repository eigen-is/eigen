// "Ready to join?", the screen a call's link opens: your own picture and devices at the left, the call and the button
// to join it at the right. Nobody in the call sees you here. The microphone and the camera are the call session's own,
// so you join with them as you set them here.

import { useAuth, useMyReference } from '@workspace/lib/auth';
import { EigenLogo } from '@workspace/ui/components/braket';
import { UserAvatar } from '@workspace/ui/components/user';
import { useState } from 'react';
import type { CallSession, CallSnapshot } from '../lib/call-session';
import { readVisitor } from '../lib/visitor';
import { CameraPreview } from './camera-preview';
import { DeviceMenus } from './device-menus';
import { JoinPanel } from './join-panel';
import { SignInButton } from './sign-in-button';

export function Lobby({ session, call }: { session: CallSession; call: CallSnapshot }) {
    const { user } = useAuth();
    const [visitorName, setVisitorName] = useState(() => readVisitor()?.name ?? '');

    return (
        <div className="flex h-dvh flex-col overflow-y-auto">
            <LobbyHeader />
            <main className="flex flex-1 flex-col items-center justify-center gap-8 p-4 lg:flex-row lg:gap-16 lg:px-12">
                <div className="flex w-full max-w-3xl flex-col gap-4 lg:flex-1">
                    <CameraPreview name={user ? user.name : visitorName} session={session} call={call} />
                    <DeviceMenus session={session} call={call} />
                </div>
                <JoinPanel
                    call={call}
                    visitorName={user ? undefined : { value: visitorName, onChange: setVisitorName }}
                    onJoin={(options) => session.join(options)}
                />
            </main>
        </div>
    );
}

function LobbyHeader() {
    const { user } = useAuth();
    const myReference = useMyReference();
    return (
        <header className="flex h-16 shrink-0 items-center justify-between gap-4 px-4">
            <p className="flex items-center gap-2 text-xl">
                <EigenLogo className="text-2xl text-app" />
                Meet
            </p>
            {user ? (
                <div className="flex min-w-0 items-center gap-3">
                    <div className="min-w-0 text-right text-sm">
                        <p className="truncate">{user.name}</p>
                        <p className="truncate text-muted-foreground">{user.email}</p>
                    </div>
                    <UserAvatar reference={myReference} />
                </div>
            ) : (
                <SignInButton />
            )}
        </header>
    );
}
