// Who is in a call, for someone who looks at it from outside: their faces and a sentence that names them. "Ready to
// join?" shows both, and so does a meeting in the list on Meet's start page.

import type { CallPerson } from '@workspace/lib/types/call';
import { UserAvatar } from '@workspace/ui/components/user';

const FACES_SHOWN = 3;

export function Faces({ people, size }: { people: readonly CallPerson[]; size?: 'sm' }) {
    if (people.length === 0) return null;
    return (
        <div className="flex shrink-0 -space-x-2">
            {people.slice(0, FACES_SHOWN).map((person) => (
                <UserAvatar
                    key={person.identity}
                    reference={person.ref}
                    name={person.name}
                    size={size}
                    className="ring-2 ring-background"
                />
            ))}
        </div>
    );
}

export function whoIsThere(people: readonly CallPerson[]): string {
    const [first, second, ...others] = people.map((person) => person.name);
    if (first === undefined) return 'No one else is here';
    if (second === undefined) return `${first} is in this call`;
    if (others.length === 0) return `${first} and ${second} are in this call`;
    return `${first}, ${second} and ${others.length} more are in this call`;
}
