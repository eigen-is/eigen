// The call itself, under Eigen's top bar: who knocks, then the people, a shared screen or a shared document with the
// people over or beside it, and the call's buttons at the foot.

import { useAuth, useIsGuest } from '@workspace/lib/auth';
import { answerKnock, showInCall } from '@workspace/lib/call';
import type { CallAnswer, CallKnock, CallPlace, KnockAnswer } from '@workspace/lib/types/call';
import type { DrivePathType } from '@workspace/lib/types/drive';
import { isChatType, isDocumentType } from '@workspace/lib/types/drive';
import { Button } from '@workspace/ui/components/button';
import { DriveFilePicker } from '@workspace/ui/components/drive/drive-file-picker';
import { AppShell, EmptyState, useLayout } from '@workspace/ui/components/layout/app';
import { UserAvatar } from '@workspace/ui/components/user';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CallSession, CallSnapshot } from '../lib/call-session';
import { useFloat } from '../lib/use-float';
import { Route as RootRoute } from '../routes/__root';
import type { ShareControls } from './call-controls';
import { CallControls } from './call-controls';
import { CallTiles } from './call-tiles';
import { FloatingCall } from './floating-call';
import type { PeopleView } from './people-panel';
import { FLOATING, PeoplePanel } from './people-panel';
import { ReadyCard } from './ready-card';
import { SharedDocument } from './shared-document';

type InCallProps = {
    place: CallPlace;
    session: CallSession;
    call: CallSnapshot;
    answer: Extract<CallAnswer, { status: 'come-in' }>;
};

export function InCall(props: InCallProps) {
    return (
        <AppShell appName="meet" rootRoute={RootRoute}>
            <CallRoom {...props} />
        </AppShell>
    );
}

function CallRoom({ place, session, call, answer }: InCallProps) {
    const { user } = useAuth();
    const isGuest = useIsGuest();
    const { setDocumentTitle } = useLayout();
    const { title, type, knocks } = answer;
    const float = useFloat();
    const [view, setView] = useState<PeopleView>(FLOATING);
    const [closedDocument, setClosedDocument] = useState<string>();
    const [picking, setPicking] = useState(false);
    const [cardClosed, setCardClosed] = useState(false);
    const me = call.people.find((person) => person.isMe);

    // A call that started from a document shows that document until somebody shares another.
    const shown =
        answer.showing ??
        (place.pathId && type && isDocumentType(type) ? { ...place, type, by: '', name: title } : null);
    const screenShared = call.people.some((person) => person.screen);
    const documentOpen = shown !== null && shown.pathId !== closedDocument && !screenShared;
    const barTitle =
        documentOpen && shown.by ? `${shown.name ?? 'A document'} · ${shown.by} shares` : title || 'Meeting';

    useEffect(() => setDocumentTitle(barTitle), [barTitle, setDocumentTitle]);
    useKeepCallOnThisPage();

    const mayShare = user !== null && !isGuest;
    const share: ShareControls = {
        document: mayShare ? () => setPicking(true) : undefined,
        stopDocument: answer.showing && answer.showing.by === me?.name ? () => showInCall(place, null) : undefined,
    };

    return (
        <div className="flex min-w-0 flex-1 flex-col bg-muted/40">
            <div className="flex flex-col gap-2 p-3 pb-0 empty:hidden">
                {call.phase === 'reconnecting' && <Notice>The connection dropped. Reconnecting...</Notice>}
                {call.deviceProblem && <Notice>{call.deviceProblem}</Notice>}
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
                        {shown.by ? `${shown.by} shares ` : ''}
                        {shown.name ?? 'A document'}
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
                        <CallTiles
                            place={place}
                            people={call.people}
                            ownsPlace={answer.ownsPlace}
                            letsIn={answer.letsIn}
                        />
                    ))}
                {documentOpen && !float?.body && <PeoplePanel people={call.people} view={view} onChange={setView} />}
                {float?.body && createPortal(<FloatingCall session={session} call={call} />, float.body)}
                {place.meetingId && call.people.length === 1 && !shown && !cardClosed && (
                    <ReadyCard
                        place={place}
                        onShareDocument={() => setPicking(true)}
                        onClose={() => setCardClosed(true)}
                    />
                )}
            </div>
            <CallControls
                place={place}
                session={session}
                call={call}
                float={float}
                share={share}
                people={documentOpen ? { view, onChange: setView } : undefined}
                onCloseDocument={documentOpen ? () => setClosedDocument(shown.pathId) : undefined}
            />
            {mayShare && (
                <DriveFilePicker
                    open={picking}
                    onOpenChange={setPicking}
                    title="Share a document"
                    canPick={(path) => isDocumentType(path.type)}
                    submitLabel="Share"
                    onSelect={([path]) => {
                        if (!path) return;
                        setClosedDocument(undefined);
                        void showInCall(place, { ownerId: path.ownerId, mountId: path.mountId, pathId: path.id });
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
