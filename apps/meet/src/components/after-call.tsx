// The page after a call, for whoever left it, was refused, opened it somewhere else, lost it or waited in vain for it.
// Someone who left goes back to Meet's home by themselves after a minute. A visitor has no home here, so they can only
// rejoin.

import { getMeetAppUrl } from '@workspace/lib/api';
import { useAuth } from '@workspace/lib/auth';
import { Button } from '@workspace/ui/components/button';
import { Column, ColumnLayout } from '@workspace/ui/components/layout/app';
import { useEffect, useState } from 'react';
import type { CallSession, CallSnapshot } from '../lib/call-session';
import { CHECK_THE_LINK } from './join-panel';
import { SignInButton } from './sign-in-button';

type AfterPhase = Extract<CallSnapshot['phase'], 'left' | 'moved' | 'refused' | 'ended' | 'never-started' | 'sign-in'>;

const TEXTS: Record<AfterPhase, { title: string; hint?: string }> = {
    left: { title: "You've left the meeting" },
    moved: { title: 'You joined this call in another tab', hint: 'This tab is no longer in it.' },
    refused: { title: "You can't join this call", hint: 'Someone in the call denied your request.' },
    ended: { title: 'You are no longer in this call', hint: 'It ended, or your access was taken away.' },
    'never-started': { title: "The call hasn't started", hint: CHECK_THE_LINK },
    'sign-in': { title: 'Sign in to join this call' },
};

export function AfterCall({ session, phase }: { session: CallSession; phase: AfterPhase }) {
    const { user } = useAuth();
    const { title, hint } = TEXTS[phase];
    return (
        <ColumnLayout>
            <Column id="after" width="flex">
                <div className="relative flex h-full flex-col items-center justify-center gap-8 p-6 text-center">
                    {phase === 'left' && user && <Countdown />}
                    <div className="space-y-2" role="status">
                        <h1 className="eigen-heading">{title}</h1>
                        {hint && <p className="text-muted-foreground">{hint}</p>}
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                        {phase === 'sign-in' && <SignInButton />}
                        {phase !== 'sign-in' && phase !== 'refused' && (
                            <Button variant="outline" onClick={() => session.look()}>
                                {phase === 'never-started' ? 'Try again' : 'Rejoin'}
                            </Button>
                        )}
                        {user && (
                            <Button asChild>
                                <a href={getMeetAppUrl()}>Return to home screen</a>
                            </Button>
                        )}
                    </div>
                </div>
            </Column>
        </ColumnLayout>
    );
}

const COUNTDOWN_SECONDS = 60;
const RADIUS = 18;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

function Countdown() {
    const [left, setLeft] = useState(COUNTDOWN_SECONDS);
    useEffect(() => {
        if (left === 0) {
            window.location.href = getMeetAppUrl();
            return;
        }
        const timer = setTimeout(() => setLeft(left - 1), 1000);
        return () => clearTimeout(timer);
    }, [left]);
    return (
        <p className="app-gutter absolute top-0 left-0 flex items-center gap-3 text-sm">
            <span className="relative flex size-10 items-center justify-center">
                <svg viewBox="0 0 40 40" className="absolute inset-0 -rotate-90" aria-hidden="true">
                    <circle cx="20" cy="20" r={RADIUS} fill="none" strokeWidth="3" className="stroke-muted" />
                    <circle
                        cx="20"
                        cy="20"
                        r={RADIUS}
                        fill="none"
                        strokeWidth="3"
                        strokeDasharray={CIRCUMFERENCE}
                        strokeDashoffset={CIRCUMFERENCE * (1 - left / COUNTDOWN_SECONDS)}
                        className="stroke-primary transition-[stroke-dashoffset] duration-1000 ease-linear"
                    />
                </svg>
                {left}
            </span>
            Returning to home screen
        </p>
    );
}
