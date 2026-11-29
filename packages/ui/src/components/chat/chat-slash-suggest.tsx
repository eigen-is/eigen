// The slash command list under a chat message box: the commands, aliases included, that start with what is typed,
// each with its help line. The box moves the selection and commits it through useSuggestions, and the list reports the
// commands it shows so a key press can pick one.

import { COMMANDS_HELP } from '@workspace/lib/chat';
import { cn } from '@workspace/ui/lib/utils';
import { useEffect, useMemo, useRef } from 'react';
import { useScrollToIndex } from '../../hooks/use-scroll-to-index';

type ChatSlashSuggestProps = {
    query: string;
    onSelect: (command: string) => void;
    visible: boolean;
    selectedIndex: number;
    onItemsChange: (commands: readonly string[]) => void;
};

export function ChatSlashSuggest({ query, onSelect, visible, selectedIndex, onItemsChange }: ChatSlashSuggestProps) {
    const listRef = useRef<HTMLUListElement>(null);
    useScrollToIndex(listRef, selectedIndex);

    const items = useMemo(() => {
        if (!visible || !query) return [];

        const q = query.toLowerCase();
        const seen = new Set<string>();
        return COMMANDS_HELP.filter((help) => {
            const primaryCmd = help.cmd.split(',')[0].split(' ')[0].trim();
            const allCmds = help.cmd.split(',').map((c) => c.trim().split(' ')[0]);
            if (seen.has(primaryCmd) || !allCmds.some((c) => c.toLowerCase().startsWith(q))) return false;
            seen.add(primaryCmd);
            return true;
        });
    }, [visible, query]);

    const cmds = useMemo(() => items.map((i) => i.cmd.split(',')[0].split(' ')[0].trim()), [items]);

    useEffect(() => {
        onItemsChange(cmds);
    }, [cmds, onItemsChange]);

    if (items.length === 0) return null;

    return (
        <ul
            ref={listRef}
            className="absolute bottom-full left-0 right-0 z-10 bg-background border rounded-md shadow-lg overflow-y-auto max-h-48 mb-1"
        >
            {items.map((item, index) => (
                <li
                    key={item.cmd}
                    className={cn('px-3 py-2 eigen-list-item', index === selectedIndex && 'eigen-list-item-active')}
                    onMouseDown={(e) => {
                        e.preventDefault();
                        onSelect(cmds[index]);
                    }}
                >
                    <div className="flex items-baseline gap-2">
                        <span className="font-mono text-xs font-medium">{item.cmd}</span>
                        <span className="text-xs text-muted-foreground truncate">{item.desc}</span>
                    </div>
                </li>
            ))}
        </ul>
    );
}
