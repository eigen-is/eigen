// The searchable list in Admin's dialogs that add someone to a team, such as Add member's users and Add to team's
// teams. A click, or the arrow keys and Enter, adds the picked row through useAddTeamMembers. While that runs, its row
// shows a spinner and a pick does nothing, and the rows stay enabled so that the search keeps its highlight.

import { useAddTeamMembers } from '@workspace/lib/admin';
import { textMatcher } from '@workspace/lib/types/search';
import { EigenLoader } from '@workspace/ui/components/braket/eigen-loader';
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@workspace/ui/components/command';
import { LoadStatus } from '@workspace/ui/components/layout/app';
import { cn } from '@workspace/ui/lib/utils';
import { Plus } from 'lucide-react';
import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';

type AddPickerProps = {
    what: 'users' | 'teams';
    placeholder: string;
    // Undefined until they load, or when that failed.
    rows: readonly { id: string; name: string; email?: string; label: ReactNode }[] | undefined;
    error: Error | null;
    // Says why there is no row to pick from.
    noneText: string;
    addOf: (id: string) => { teamId: string; userIds: string[] };
    // For a dialog that ends with one pick. Without it the search empties for the next.
    onAdded?: () => void;
};

export function AddPicker({ what, placeholder, rows, error, noneText, addOf, onAdded }: AddPickerProps) {
    const [search, setSearch] = useState('');
    const [picked, setPicked] = useState<string>();
    const { mutate, isPending } = useAddTeamMembers();
    const matches = textMatcher(search);
    const found = rows
        ?.filter(({ name, email = '' }) => matches(name, email))
        .sort((a, b) => a.name.localeCompare(b.name));

    // When the search or the rows change, as an added one leaves, the highlight is back on the first, scrolled into view.
    // The list's own move there scrolls to the row it left, and Enter would then add someone who is out of sight.
    const listRef = useRef<HTMLDivElement>(null);
    const [moved, setMoved] = useState({ shown: '', id: '' });
    const shown = [search, ...(found ?? []).map(({ id }) => id)].join(' ');
    const highlighted = moved.shown === shown ? moved.id : found?.[0]?.id;
    useEffect(() => {
        if (listRef.current) listRef.current.scrollTop = 0;
    }, [shown]);

    const pick = (id: string) => {
        if (isPending) return;
        setPicked(id);
        mutate(addOf(id), { onSettled: onAdded });
        if (!onAdded) setSearch('');
    };

    return (
        // A dark dialog is darker than a popover, and the list's gutter reaches outside the box.
        <Command
            label={`Search ${what}`}
            shouldFilter={false}
            value={highlighted ?? ''}
            onValueChange={(id) => setMoved({ shown, id })}
            className="overflow-visible bg-transparent"
        >
            <CommandInput placeholder={placeholder} value={search} onValueChange={setSearch} autoFocus />
            <CommandList ref={listRef} className="app-gutter-bleed max-h-64" label={what}>
                {!rows && <LoadStatus what={what} error={error} />}
                {rows && <CommandEmpty>{rows.length ? `No ${what} match your search.` : noneText}</CommandEmpty>}
                {found?.map(({ id, label }) => {
                    const adding = isPending && picked === id;
                    return (
                        <CommandItem key={id} value={id} className="gap-3 py-2" onSelect={pick}>
                            {label}
                            {adding && <EigenLoader className="eigen-late" />}
                            <Plus className={cn(adding && 'eigen-until-late')} />
                        </CommandItem>
                    );
                })}
            </CommandList>
        </Command>
    );
}
