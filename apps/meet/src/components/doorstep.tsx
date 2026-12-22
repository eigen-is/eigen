// What the call window says while the person is not in the call: before it starts, at the door, and after it ended. A
// visitor types a name here, and whoever may not walk in asks to join.

import { useNavigate } from '@tanstack/react-router';
import { getMeetAppUrl } from '@workspace/lib/api';
import { useAuth } from '@workspace/lib/auth';
import { VISITOR_NAME_MAX_LENGTH } from '@workspace/lib/constants/call';
import { usePublicConfig } from '@workspace/lib/public';
import type { CallPlace } from '@workspace/lib/types/call';
import { EigenLogo } from '@workspace/ui/components/braket';
import { Button } from '@workspace/ui/components/button';
import { FormShell } from '@workspace/ui/components/form-shell';
import { loginLocation } from '@workspace/ui/components/layout/pages';
import { TextField } from '@workspace/ui/components/text-field';
import type { ReactNode } from 'react';
import { useState } from 'react';
import type { CallSession, CallSnapshot } from '../lib/call-session';
import { readVisitor } from '../lib/visitor';

type DoorstepProps = { place: CallPlace; session: CallSession; call: CallSnapshot };

const KNOCK_PROBLEMS: Record<string, string> = {
    'nobody-can-share': 'Nobody in the call can let you in. Ask someone to share it with you.',
    'too-many': 'Too many people are waiting to join. Try again in a few minutes.',
};

export function Doorstep({ place, session, call }: DoorstepProps) {
    const { user } = useAuth();
    const isVisitor = !user;
    const again = (label: string, leaveOther = false) => (
        <Button onClick={() => session.join(leaveOther)}>{label}</Button>
    );

    switch (call.phase) {
        case 'sign-in':
            return (
                <Step title="Sign in to join this call">
                    <SignInButton />
                </Step>
            );
        case 'not-started':
            // Someone early types their name now, and knocks by itself once the call goes on.
            if (isVisitor && !readVisitor()) return <NameStep session={session} started={false} />;
            return (
                <Step
                    title="The call hasn't started yet"
                    hint="Keep this window open. You join as soon as it starts."
                />
            );
        case 'ask-first':
            if (isVisitor) return <NameStep session={session} started />;
            return (
                <Step
                    title="Ask to join this call"
                    hint={
                        place.meetingId
                            ? 'Someone in the call lets you in.'
                            : "It isn't shared with you. Someone in the call can share it and let you in."
                    }
                >
                    <Button onClick={() => session.askToJoin()}>Ask to join</Button>
                </Step>
            );
        case 'waiting':
            return <Step title="Waiting to be let in" hint="The people in the call see that you are here." />;
        case 'cant-knock':
            return (
                <Step title="You can't join now" hint={KNOCK_PROBLEMS[call.reason ?? '']}>
                    {again('Try again')}
                </Step>
            );
        case 'refused':
            return <Step title="You weren't let in" hint="You can ask again in ten minutes." />;
        case 'full':
            return <Step title="This call is full" hint="You join as soon as somebody leaves." />;
        case 'busy':
            return (
                <Step
                    title="Leave your other call and join this one?"
                    hint={call.reason ? `You are in the call of ${call.reason}.` : undefined}
                >
                    <HomeButton />
                    {again('Leave and join', true)}
                </Step>
            );
        case 'moved':
            return (
                <Step title="You joined a call in another window" hint="This window is no longer in it.">
                    {again('Join here instead', true)}
                </Step>
            );
        case 'left':
            return (
                <Step title="You left the meeting">
                    {again('Rejoin')}
                    {user && <HomeButton />}
                </Step>
            );
        case 'ended':
            return (
                <Step title="You are no longer in this call" hint="It ended, or your access was taken away.">
                    {again('Try again')}
                </Step>
            );
        default:
            return (
                <Step title="Joining didn't work" hint={call.reason}>
                    {again('Try again')}
                </Step>
            );
    }
}

function Step({ title, hint, children }: { title: string; hint?: string; children?: ReactNode }) {
    const { data: config } = usePublicConfig();
    return (
        <main className="flex h-dvh flex-col items-center justify-center gap-6 p-6 text-center">
            <EigenLogo className="text-4xl text-app" />
            <div className="space-y-2" role="status">
                <h1 className="text-xl font-semibold">{title}</h1>
                {hint && <p className="max-w-sm text-sm text-muted-foreground">{hint}</p>}
            </div>
            {children && <div className="flex flex-wrap items-center justify-center gap-2">{children}</div>}
            <p className="text-xs text-muted-foreground">{config?.orgName}</p>
        </main>
    );
}

function HomeButton() {
    return (
        <Button variant="outline" asChild>
            <a href={getMeetAppUrl()}>Back to Meet</a>
        </Button>
    );
}

function NameStep({ session, started }: { session: CallSession; started: boolean }) {
    const [name, setName] = useState(() => readVisitor()?.name ?? '');
    return (
        <Step
            title={started ? 'Join the call' : "The call hasn't started yet"}
            hint={
                started
                    ? 'Type your name, so the others know who you are.'
                    : 'Type your name, and you join once it starts.'
            }
        >
            <FormShell
                className="flex w-72 flex-col gap-4 text-left"
                onSubmit={() => {
                    if (!name.trim()) return false;
                    return session.askToJoin(name.trim());
                }}
            >
                <TextField label="Your name" value={name} onChange={setName} maxLength={VISITOR_NAME_MAX_LENGTH} />
                <Button type="submit" disabled={!name.trim()}>
                    Ask to join
                </Button>
                <SignInButton />
            </FormShell>
        </Step>
    );
}

function SignInButton() {
    const navigate = useNavigate();
    return (
        <Button
            type="button"
            variant="outline"
            onClick={() => navigate(loginLocation({ publicHref: window.location.href }))}
        >
            Sign in
        </Button>
    );
}
