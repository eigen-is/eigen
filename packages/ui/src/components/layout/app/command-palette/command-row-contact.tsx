// A person in the command palette's results, at palette density: a small picture that matches the icons of the other
// rows, the name and the address. A team member shows as usePerson says; a personal contact shows its own card.

import { shownPlainPerson, usePerson } from '@workspace/lib/public';
import type { PaletteResult } from '@workspace/lib/types/command-palette';
import { Avatar, AvatarImage } from '@workspace/ui/components/avatar';
import { CommandItem } from '@workspace/ui/components/command';

type Props = {
    result: Extract<PaletteResult, { kind: 'contact' }>;
    onSelect: () => void;
};

export function CommandRowContact({ result, onSelect }: Props) {
    const { payload } = result;
    const person = usePerson(payload.ref);
    const { displayName, resolvedEmail, avatarSrc } = payload.ref
        ? person
        : shownPlainPerson({ name: payload.displayName, email: payload.email, imageUrl: payload.avatar });
    return (
        <CommandItem onSelect={onSelect} value={result.id}>
            <Avatar className="h-5 w-5 print-exact select-none shrink-0">
                <AvatarImage src={avatarSrc} alt={displayName} />
            </Avatar>
            <div className="flex flex-col flex-1 min-w-0">
                <span className="truncate">{displayName}</span>
                {resolvedEmail && resolvedEmail !== displayName && (
                    <span className="text-xs text-muted-foreground truncate">{resolvedEmail}</span>
                )}
            </div>
        </CommandItem>
    );
}
