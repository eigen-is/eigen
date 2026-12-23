// The call itself, under Eigen's top bar: who knocks, then the people, a shared screen or a shared document with the
// people over or beside it, and the call's buttons at the foot.

import { useAnswerKnock, useShowInCall } from '@workspace/lib/call';
import type { CallAnswer, CallKnock, MeetingRef } from '@workspace/lib/types/call';
import { isDocumentType } from '@workspace/lib/types/drive';
import { Button } from '@workspace/ui/components/button';
import { DriveFilePicker } from '@workspace/ui/components/drive/drive-file-picker';
import { EmptyState, useLayout } from '@workspace/ui/components/layout/app';
import { UserAvatar } from '@workspace/ui/components/user';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CallSession, CallSnapshot } from '../lib/call-session';
import { useFloat } from '../lib/use-float';
import type { ShareControls } from './call-controls';
import { CallControls } from './call-controls';
import { CallTiles } from './call-tiles';
import { FloatingCall } from './floating-call';
import type { PeopleView } from './people-panel';
import { FLOATING, PeoplePanel } from './people-panel';
import { ReadyCard } from './ready-card';
import { SharedDocument } from './shared-document';

type InCallProps = {
    meeting: MeetingRef;
    session: CallSession;
    call: CallSnapshot;
    answer: Extract<CallAnswer, { status: 'come-in' }>;
};

export function InCall({ meeting, session, call, answer }: InCallProps) {
    const { setDocumentTitle, isMobile } = useLayout();
    const { title, access, knocks, showing: shown } = answer;
    const float = useFloat();
    const [pickedView, setView] = useState<PeopleView>(FLOATING);
    // A phone has no room for a sidebar, also after it was turned.
    const view = isMobile && pickedView.kind === 'sidebar' ? FLOATING : pickedView;
    const [closedDocument, setClosedDocument] = useState<string>();
    const [picking, setPicking] = useState(false);
    const [cardClosed, setCardClosed] = useState(false);
    const showInCall = useShowInCall(meeting);
    const me = call.people.find((person) => person.isMe);
    const isColleague = me?.kind === 'colleague';
    // Once somebody came, the link has been sent.
    if (call.people.length > 1 && !cardClosed) setCardClosed(true);

    const screenShared = call.people.some((person) => person.screen);
    const documentOpen = shown !== null && shown.pathId !== closedDocument && !screenShared;
    const barTitle = documentOpen ? `${shown.name ?? 'A document'} · ${shown.by} shares` : title || 'Meeting';

    useEffect(() => setDocumentTitle(barTitle), [barTitle, setDocumentTitle]);
    useKeepCallOnThisPage();

    const share: ShareControls = {
        document: isColleague ? () => setPicking(true) : undefined,
        stopDocument: shown && shown.by === me?.name ? () => showInCall.mutate(null) : undefined,
    };

    return (
        <div className="flex min-w-0 flex-1 flex-col bg-muted/40">
            {/* Always here, since a screen reader says only what changes in a region it already knows. */}
            <div aria-live="polite" className="flex flex-col gap-2 p-3 pb-0 empty:p-0">
                {call.phase === 'reconnecting' && <Notice>The connection dropped. Reconnecting...</Notice>}
                {[call.microphone.problem, call.camera.problem, call.deviceProblem].map(
                    (problem) => problem && <Notice key={problem}>{problem}</Notice>,
                )}
                {call.soundBlocked && (
                    <Notice action={<Button onClick={() => session.startSound()}>Turn on sound</Button>}>
                        Your browser waits for a click before it plays the call.
                    </Notice>
                )}
                {shown && !documentOpen && !screenShared && (
                    <Notice
                        action={
                            <Button variant="outline" size="sm" onClick={() => setClosedDocument(undefined)}>
                                Back to it
                            </Button>
                        }
                    >
                        {shown.by} shares {shown.name ?? 'a document'}
                    </Notice>
                )}
                {knocks.map((knock) => (
                    <Knock key={knock.identity} meeting={meeting} knock={knock} onAnswered={session.ask} />
                ))}
            </div>
            <div className="relative flex min-h-0 flex-1">
                {shown && <SharedDocument shown={shown} hidden={!documentOpen} />}
                {!documentOpen &&
                    (float?.body ? (
                        <EmptyState
                            message="The call floats in a small window."
                            action={
                                <Button variant="outline" onClick={float.toggle}>
                                    Bring it back
                                </Button>
                            }
                        />
                    ) : (
                        <CallTiles meeting={meeting} people={call.people} ownsMeeting={answer.ownsMeeting} />
                    ))}
                {documentOpen && !float?.body && <PeoplePanel people={call.people} view={view} onChange={setView} />}
                {float?.body && createPortal(<FloatingCall session={session} call={call} />, float.body)}
                {isColleague && !shown && !cardClosed && (
                    <ReadyCard
                        meeting={meeting}
                        access={access}
                        onShareDocument={() => setPicking(true)}
                        onClose={() => setCardClosed(true)}
                    />
                )}
            </div>
            <CallControls
                meeting={meeting}
                title={title}
                session={session}
                call={call}
                float={float}
                share={share}
                openDocument={
                    documentOpen
                        ? { view, onViewChange: setView, onClose: () => setClosedDocument(shown.pathId) }
                        : undefined
                }
            />
            {isColleague && (
                <DriveFilePicker
                    open={picking}
                    onOpenChange={setPicking}
                    title="Share a document"
                    canPick={(path) => isDocumentType(path.type)}
                    submitLabel="Share"
                    onSelect={([path]) => {
                        if (!path) return;
                        setClosedDocument(undefined);
                        showInCall.mutate({ ownerId: path.ownerId, mountId: path.mountId, pathId: path.id });
                    }}
                />
            )}
        </div>
    );
}

// The call ends with its page, so every link on it opens a new tab, the app switcher's too, and anything else that
// would leave the page asks first.
function useKeepCallOnThisPage(): void {
    useEffect(() => {
        const openInNewTab = (event: MouseEvent) => {
            const link = event.target instanceof Element && event.target.closest('a[href]');
            if (link) link.setAttribute('target', '_blank');
        };
        const askFirst = (event: BeforeUnloadEvent) => event.preventDefault();
        document.addEventListener('click', openInNewTab, true);
        window.addEventListener('beforeunload', askFirst);
        return () => {
            document.removeEventListener('click', openInNewTab, true);
            window.removeEventListener('beforeunload', askFirst);
        };
    }, []);
}

function Notice({ children, action }: { children: ReactNode; action?: ReactNode }) {
    return (
        <div className="flex items-center gap-3 rounded-md border bg-background px-3 py-2 text-sm">
            <p className="flex-1">{children}</p>
            {action}
        </div>
    );
}

type KnockProps = { meeting: MeetingRef; knock: CallKnock; onAnswered: () => void };

function Knock({ meeting, knock, onAnswered }: KnockProps) {
    const { mutate, isPending, variables } = useAnswerKnock(meeting);
    const { identity, name, email, kind, ref } = knock;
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
                {kind === 'visitor' && <p className="text-muted-foreground">A visitor. Nobody checked this name.</p>}
            </div>
            <div className="flex gap-2">
                <Button
                    variant="outline"
                    size="sm"
                    pending={isPending && variables.answer === 'refuse'}
                    disabled={isPending && variables.answer !== 'refuse'}
                    onClick={() => mutate({ identity, answer: 'refuse' }, { onSettled: onAnswered })}
                >
                    Refuse
                </Button>
                <Button
                    size="sm"
                    pending={isPending && variables.answer === 'let-in'}
                    disabled={isPending && variables.answer !== 'let-in'}
                    onClick={() => mutate({ identity, answer: 'let-in' }, { onSettled: onAnswered })}
                >
                    Let in
                </Button>
            </div>
        </section>
    );
}
