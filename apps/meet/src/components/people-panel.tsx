// The people in the call while a shared document is open: a small panel that floats over it, or a sidebar beside it. The
// floating panel drags to a corner, or to the left or right edge, where it becomes the sidebar. On a phone it only
// floats.

import { useLayout } from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { usePointerDrag } from '@workspace/ui/hooks/use-pointer-drag';
import { cn } from '@workspace/ui/lib/utils';
import { PanelLeft, PanelRight, PictureInPicture, X } from 'lucide-react';
import type { PointerEvent } from 'react';
import { useState } from 'react';
import type { PersonInCall } from '../lib/call-session';
import { mostlyOthers, Tile } from './call-tiles';

export type PeopleView =
    | { kind: 'floating'; right: boolean; bottom: boolean }
    | { kind: 'sidebar'; right: boolean }
    | { kind: 'hidden' };

export const FLOATING: PeopleView = { kind: 'floating', right: true, bottom: true };

// How close to an edge the pointer has to be to dock the panel there.
const EDGE_PX = 40;
const FLOATING_TILES = 3;

type PeoplePanelProps = { people: readonly PersonInCall[]; view: PeopleView; onChange: (view: PeopleView) => void };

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
    const [edge, setEdge] = useState<'left' | 'right' | null>(null);
    const shown = mostlyOthers(people, FLOATING_TILES);
    const { isMobile } = useLayout();
    const startDrag = usePointerDrag();

    const drag = (down: PointerEvent<HTMLElement>) => {
        const element = down.currentTarget;
        const room = element.parentElement?.getBoundingClientRect();
        const onButton = down.target instanceof Element && down.target.closest('button');
        if (!room || onButton || down.button !== 0) return;
        let dropped: PeopleView | undefined;
        const stop = () => {
            element.style.translate = '';
            setEdge(null);
        };
        startDrag(down, {
            move: ({ clientX, clientY }) => {
                element.style.translate = `${clientX - down.clientX}px ${clientY - down.clientY}px`;
                const right = clientX > room.left + room.width / 2;
                const atEdge = right ? clientX > room.right - EDGE_PX : clientX < room.left + EDGE_PX;
                const docks = atEdge && !isMobile;
                setEdge(docks ? (right ? 'right' : 'left') : null);
                dropped = docks
                    ? { kind: 'sidebar', right }
                    : { kind: 'floating', right, bottom: clientY > room.top + room.height / 2 };
            },
            end: () => {
                stop();
                if (dropped) onChange(dropped);
            },
            cancel: stop,
        });
    };

    return (
        <>
            {edge && (
                <div
                    aria-hidden="true"
                    className={cn(
                        'absolute inset-y-0 w-52 border-2 border-dashed border-(--app-current-color) bg-(--app-current-color-soft)',
                        edge === 'left' ? 'left-0' : 'right-0',
                    )}
                />
            )}
            <aside
                aria-label="People"
                onPointerDown={drag}
                className={cn(
                    'absolute flex w-28 cursor-grab touch-none flex-col gap-1.5 rounded-lg border bg-background p-1.5 shadow-md select-none active:cursor-grabbing sm:w-48',
                    view.right ? 'right-4' : 'left-4',
                    view.bottom ? 'bottom-4' : 'top-4',
                )}
            >
                <div className="flex items-center justify-between pl-1.5 max-sm:hidden">
                    <span className="text-xs text-muted-foreground">{people.length} in the call</span>
                    <span className="flex">
                        {!isMobile && (
                            <TooltipButton
                                icon={PanelRight}
                                tooltipText="Move to the sidebar"
                                className="size-6"
                                onClick={() => onChange({ kind: 'sidebar', right: true })}
                            />
                        )}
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
