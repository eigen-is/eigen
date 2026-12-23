// The page after a call, for whoever is no longer in it or never got in, such as someone who left or was refused. It says
// why, and what they can do next. Someone who left goes back to Meet's start page by themselves after a minute. A guest
// or a visitor has no start page, so they can only rejoin or sign in.

import { useNavigate } from '@tanstack/react-router';
import { getMeetAppUrl } from '@workspace/lib/api';
import { useAuth, useIsGuest } from '@workspace/lib/auth';
import { Button } from '@workspace/ui/components/button';
import { Column, ColumnLayout } from '@workspace/ui/components/layout/app';
import { loginLocation } from '@workspace/ui/components/layout/pages';
import { useEffect, useState } from 'react';
import type { CallSession, CallSnapshot } from '../lib/call-session';
import { CHECK_THE_LINK } from './join-panel';

type AfterPhase = Extract<CallSnapshot['phase'], 'left' | 'moved' | 'refused' | 'ended' | 'never-started' | 'sign-in'>;

const TEXTS: Record<AfterPhase, { title: string; hint?: string }> = {
    left: { title: "You've left the meeting" },
    moved: { title: 'You joined this call in another tab', hint: 'This tab is no longer in it.' },
    refused: { title: "You can't join this call", hint: 'Someone in the call refused your request.' },
    ended: { title: 'You are no longer in this call', hint: 'It ended, or your access was taken away.' },
    'never-started': { title: "The call hasn't started", hint: CHECK_THE_LINK },
    'sign-in': { title: 'Sign in to join this call' },
};

export function AfterCall({ session, phase }: { session: CallSession; phase: AfterPhase }) {
    const { user } = useAuth();
    const isGuest = useIsGuest();
    const hasHome = user !== null && !isGuest;
    const navigate = useNavigate();
    const { title, hint } = TEXTS[phase];
    return (
        <ColumnLayout>
            <Column id="after" width="flex">
                <div className="relative flex h-full flex-col items-center justify-center gap-8 p-6 text-center">
                    {phase === 'left' && hasHome && <Countdown />}
                    <div className="space-y-2" role="status">
                        <h1 className="eigen-heading">{title}</h1>
                        {hint && <p className="text-muted-foreground">{hint}</p>}
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                        {phase === 'sign-in' && (
                            <Button
                                variant="outline"
                                onClick={() => navigate(loginLocation({ publicHref: window.location.href }))}
                            >
                                Sign in
                            </Button>
                        )}
                        {phase !== 'sign-in' && phase !== 'refused' && (
                            <Button variant="outline" onClick={() => session.look()}>
                                {phase === 'never-started' ? 'Try again' : 'Rejoin'}
                            </Button>
                        )}
                        {hasHome && (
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
