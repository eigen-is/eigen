// The call itself: who knocks on top, the people or a shared screen in the middle, and the buttons at the foot.

import { answerKnock, showInCall } from '@workspace/lib/call';
import type { CallAnswer, CallKnock, CallPlace, KnockAnswer } from '@workspace/lib/types/call';
import type { DrivePathType } from '@workspace/lib/types/drive';
import { isChatType } from '@workspace/lib/types/drive';
import { Button } from '@workspace/ui/components/button';
import { EmptyState } from '@workspace/ui/components/layout/app';
import { UserAvatar } from '@workspace/ui/components/user';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { CallSession, CallSnapshot } from '../lib/call-session';
import { useFloat } from '../lib/use-float';
import { CallControls } from './call-controls';
import { CallTiles } from './call-tiles';
import { FloatingCall } from './floating-call';

type InCallProps = {
    place: CallPlace;
    session: CallSession;
    call: CallSnapshot;
    answer: Extract<CallAnswer, { status: 'come-in' }>;
};

export function InCall({ place, session, call, answer }: InCallProps) {
    const { title, type, knocks, showing } = answer;
    const float = useFloat();
    const me = call.people.find((person) => person.isMe);

    return (
        <main className="flex h-dvh flex-col bg-muted/40">
            <div className="flex flex-col gap-2 p-3 pb-0 empty:hidden">
                {call.phase === 'reconnecting' && <Notice>The connection dropped. Reconnecting...</Notice>}
                {call.deviceProblem && <Notice>{call.deviceProblem}</Notice>}
                {call.soundBlocked && (
                    <Notice action={<Button onClick={() => session.startSound()}>Turn on sound</Button>}>
                        Your browser waits for a click before it plays the call.
                    </Notice>
                )}
                {showing && (
                    <Notice
                        action={
                            showing.by === me?.name && (
                                <Button variant="outline" size="sm" onClick={() => showInCall(place, null)}>
                                    Stop showing
                                </Button>
                            )
                        }
                    >
                        {showing.by} is showing {showing.name ?? "a document you can't open"}
                    </Notice>
                )}
                {knocks.map((knock) => (
                    <Knock
                        key={knock.identity}
                        knock={knock}
                        shares={place.meetingId ? undefined : { title, type }}
                        onAnswer={async (picked) => {
                            await answerKnock(place, knock.identity, picked);
                            await session.ask();
                        }}
                    />
                ))}
            </div>
            {float?.body ? (
                <>
                    <EmptyState
                        message="The call floats in a small window."
                        action={
                            <Button variant="outline" onClick={float.toggle}>
                                Bring it back
                            </Button>
                        }
                    />
                    {createPortal(<FloatingCall session={session} call={call} />, float.body)}
                </>
            ) : (
                <CallTiles place={place} people={call.people} ownsPlace={answer.ownsPlace} letsIn={answer.letsIn} />
            )}
            <CallControls place={place} title={title} session={session} call={call} float={float} />
        </main>
    );
}

function Notice({ children, action }: { children: ReactNode; action?: ReactNode }) {
    return (
        <div role="status" className="flex items-center gap-3 rounded-md border bg-background px-3 py-2 text-sm">
            <p className="flex-1">{children}</p>
            {action}
        </div>
    );
}

type KnockProps = {
    knock: CallKnock;
    // The document or chat that letting them in shares, or nothing at a Meeting.
    shares?: { title: string; type?: DrivePathType };
    onAnswer: (answer: KnockAnswer) => void;
};

function Knock({ knock, shares, onAnswer }: KnockProps) {
    const { name, email, kind, ref } = knock;
    const isChat = shares?.type && isChatType(shares.type);
    return (
        <section
            aria-label={`${name} wants to join`}
            className="flex flex-wrap items-center gap-3 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm"
        >
            <UserAvatar reference={ref} name={name} />
            <div className="min-w-52 flex-1">
                <p>
                    <span className="font-medium">{name}</span>
                    {email && (
                        <span className="text-muted-foreground">
                            {' '}
                            ({email}
                            {kind === 'guest' && ', guest'})
                        </span>
                    )}{' '}
                    wants to join.
                </p>
                {shares && (
                    <p className="text-muted-foreground">
                        This also shares {shares.title} with them, and they keep it after the call.
                        {isChat && ' They can read everything written before.'}
                    </p>
                )}
                {kind === 'visitor' && <p className="text-muted-foreground">A visitor. Nobody checked this name.</p>}
            </div>
            <div className="flex gap-2">
                <Button variant="outline" size="sm" onClick={() => onAnswer('refuse')}>
                    {shares ? 'Not now' : 'Refuse'}
                </Button>
                {shares ? (
                    <>
                        <Button variant="outline" size="sm" onClick={() => onAnswer('view')}>
                            Can view
                        </Button>
                        <Button size="sm" onClick={() => onAnswer('edit')}>
                            Can edit
                        </Button>
                    </>
                ) : (
                    <Button size="sm" onClick={() => onAnswer('let-in')}>
                        Let in
                    </Button>
                )}
            </div>
        </section>
    );
}
