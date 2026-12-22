// The people in the call while a document or a screen is shared: a small panel that floats over it, or a sidebar beside
// it. The floating panel drags to a corner, or to the left or right edge, where it becomes the sidebar.

import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { cn } from '@workspace/ui/lib/utils';
import { PanelLeft, PanelRight, PictureInPicture, X } from 'lucide-react';
import type { PointerEvent } from 'react';
import { useRef, useState } from 'react';
import type { PersonInCall } from '../lib/call-session';
import { Tile } from './call-tiles';

export type PeopleView =
    | { kind: 'floating'; right: boolean; bottom: boolean }
    | { kind: 'sidebar'; right: boolean }
    | { kind: 'hidden' };

export const FLOATING: PeopleView = { kind: 'floating', right: true, bottom: true };

// How close to an edge the pointer has to be to dock the panel there.
const EDGE_PX = 40;
const FLOATING_TILES = 3;

type PeoplePanelProps = { people: PersonInCall[]; view: PeopleView; onChange: (view: PeopleView) => void };

export function PeoplePanel({ people, view, onChange }: PeoplePanelProps) {
    if (view.kind === 'hidden') return null;
    if (view.kind === 'floating') return <FloatingPeople people={people} view={view} onChange={onChange} />;
    const { right } = view;
    return (
        <aside
            aria-label="People"
            className={cn(
                'flex w-52 shrink-0 flex-col gap-2 overflow-y-auto p-2',
                right ? 'border-l' : 'order-first border-r',
            )}
        >
            <div className="flex justify-end">
                <TooltipButton
                    icon={right ? PanelLeft : PanelRight}
                    tooltipText={right ? 'Move to the left' : 'Move to the right'}
                    onClick={() => onChange({ kind: 'sidebar', right: !right })}
                />
                <TooltipButton icon={PictureInPicture} tooltipText="Float" onClick={() => onChange(FLOATING)} />
            </div>
            {people.map((person) => (
                <Tile key={person.identity} person={person} small />
            ))}
        </aside>
    );
}

type FloatingPeopleProps = PeoplePanelProps & { view: Extract<PeopleView, { kind: 'floating' }> };

function FloatingPeople({ people, view, onChange }: FloatingPeopleProps) {
    const panel = useRef<HTMLElement>(null);
    const [edge, setEdge] = useState<'left' | 'right' | null>(null);
    const others = people.filter((person) => !person.isMe);
    const shown = (others.length > 0 ? others : people).slice(0, FLOATING_TILES);

    const drag = (down: PointerEvent<HTMLElement>) => {
        const element = panel.current;
        const room = element?.parentElement?.getBoundingClientRect();
        if (!element || !room || (down.target instanceof Element && down.target.closest('button'))) return;
        // The capture keeps the pointer here while it passes over the document's frame.
        element.setPointerCapture(down.pointerId);
        const edgeAt = (x: number) => (x > room.right - EDGE_PX ? 'right' : x < room.left + EDGE_PX ? 'left' : null);
        element.onpointermove = (move) => {
            element.style.translate = `${move.clientX - down.clientX}px ${move.clientY - down.clientY}px`;
            setEdge(edgeAt(move.clientX));
        };
        const stop = () => {
            element.onpointermove = null;
            element.onpointerup = null;
            element.onpointercancel = null;
            element.style.translate = '';
            setEdge(null);
        };
        element.onpointercancel = stop;
        element.onpointerup = (up) => {
            stop();
            const dropped = edgeAt(up.clientX);
            if (dropped) onChange({ kind: 'sidebar', right: dropped === 'right' });
            else
                onChange({
                    kind: 'floating',
                    right: up.clientX > room.left + room.width / 2,
                    bottom: up.clientY > room.top + room.height / 2,
                });
        };
    };

    return (
        <>
            {edge && (
                <div
                    aria-hidden="true"
                    className={cn(
                        'absolute inset-y-0 z-10 w-52 border-2 border-dashed border-app bg-app/10',
                        edge === 'left' ? 'left-0' : 'right-0',
                    )}
                />
            )}
            <aside
                ref={panel}
                aria-label="People"
                onPointerDown={drag}
                className={cn(
                    'absolute z-20 flex w-28 cursor-grab touch-none flex-col gap-1.5 rounded-xl border bg-background p-1.5 shadow-xl select-none active:cursor-grabbing sm:w-48',
                    view.right ? 'right-4' : 'left-4',
                    view.bottom ? 'bottom-4' : 'top-4',
                )}
            >
                <div className="flex items-center justify-between pl-1.5 max-sm:hidden">
                    <span className="text-xs text-muted-foreground">{people.length} in the call</span>
                    <span className="flex">
                        <TooltipButton
                            icon={PanelRight}
                            tooltipText="Move to the sidebar"
                            className="size-6"
                            onClick={() => onChange({ kind: 'sidebar', right: true })}
                        />
                        <TooltipButton
                            icon={X}
                            tooltipText="Hide"
                            className="size-6"
                            onClick={() => onChange({ kind: 'hidden' })}
                        />
                    </span>
                </div>
                {shown.map((person, i) => (
                    <div key={person.identity} className={cn('flex *:w-full', i > 0 && 'max-sm:hidden')}>
                        <Tile person={person} small />
                    </div>
                ))}
            </aside>
        </>
    );
}
