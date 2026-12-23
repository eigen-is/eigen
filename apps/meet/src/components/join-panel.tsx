// The right side of "Ready to join?": who is in the call, the one button that joins it, and what the person waits for
// after they pressed it. A visitor types their name first. It says who is there only to whom the API tells it.

import { VISITOR_NAME_MAX_LENGTH } from '@workspace/lib/constants/call';
import { FIELD_MESSAGES } from '@workspace/lib/validation';
import { Button } from '@workspace/ui/components/button';
import { FormShell } from '@workspace/ui/components/form-shell';
import { TextField } from '@workspace/ui/components/text-field';
import { UserAvatar } from '@workspace/ui/components/user';
import type { CallSnapshot, JoinOptions } from '../lib/call-session';

const FACES_SHOWN = 3;

const KNOCK_PROBLEMS = {
    'nobody-lets-in': 'Nobody in the call can let you in right now. Try again in a minute.',
    'too-many': 'Too many people are waiting to join. Try again in a few minutes.',
};

type JoinPanelProps = {
    call: CallSnapshot;
    // Only a visitor types one.
    visitorName?: { value: string; onChange: (name: string) => void };
    onJoin: (options: JoinOptions) => Promise<void>;
};

export function JoinPanel({ call, visitorName, onJoin }: JoinPanelProps) {
    const { phase, wantsIn, ready, problem } = call;
    const waits = wantsIn && (phase === 'waiting' || phase === 'not-started');
    // Nobody knows yet what the button does before the first answer.
    const pending = wantsIn || phase === 'asking';
    const people = phase === 'busy' ? undefined : ready?.call?.people;
    const name = visitorName?.value.trim();
    const text = textOf(call) ?? (people && whoIsThere(people.map((person) => person.name)));

    return (
        <div className="flex w-full max-w-sm flex-col items-center gap-6 text-center lg:w-80">
            <div className="flex flex-col items-center gap-3" role="status">
                <h1 className="text-2xl">
                    {phase === 'busy' ? 'Leave your other call and join this one?' : 'Ready to join?'}
                </h1>
                {people && people.length > 0 && (
                    <div className="flex -space-x-2">
                        {people.slice(0, FACES_SHOWN).map((person) => (
                            <UserAvatar
                                key={person.identity}
                                reference={person.ref}
                                name={person.name}
                                className="ring-2 ring-background"
                            />
                        ))}
                    </div>
                )}
                {text && <p className="text-sm text-muted-foreground">{text}</p>}
                {problem && <p className="text-sm text-destructive">{problem}</p>}
            </div>
            {!waits && (
                <FormShell
                    className="flex w-full flex-col items-center gap-4"
                    autoFocus={visitorName !== undefined}
                    onSubmit={() => {
                        if (name === '') return false;
                        if (!pending) return onJoin({ name, leaveOther: phase === 'busy' });
                    }}
                >
                    {visitorName && (
                        <>
                            <p className="font-medium">What's your name?</p>
                            <TextField
                                label="Your name"
                                labelClassName="sr-only"
                                placeholder="Your name"
                                autoComplete="name"
                                maxLength={VISITOR_NAME_MAX_LENGTH}
                                value={visitorName.value}
                                onChange={visitorName.onChange}
                                problem={!name && FIELD_MESSAGES.nameMissing}
                            />
                        </>
                    )}
                    <Button type="submit" pending={pending} className="h-12 min-w-48 rounded-full px-8 text-base">
                        {joinLabel(call)}
                    </Button>
                </FormShell>
            )}
        </div>
    );
}

function textOf({ phase, wantsIn, cantKnock }: CallSnapshot): string | undefined {
    if (phase === 'not-started') return "The call hasn't started yet. You join as soon as it starts.";
    if (phase === 'waiting' && wantsIn) return 'Asking to be let in...';
    if (phase === 'full') return 'This call is full.';
    return cantKnock && KNOCK_PROBLEMS[cantKnock];
}

export function joinLabel({ phase, ready }: Pick<CallSnapshot, 'phase' | 'ready'>): string {
    switch (phase) {
        case 'busy':
            return 'Leave and join';
        case 'full':
        case 'cant-knock':
            return 'Try again';
        // Also someone who knocked and then loaded the page again.
        case 'ask-first':
        case 'waiting':
            return 'Ask to join';
        case 'not-started':
            return 'Wait to join';
        default:
            return ready?.alreadyIn ? 'Switch here' : 'Join now';
    }
}

export function whoIsThere(names: readonly string[]): string {
    const [first, second, ...others] = names;
    if (first === undefined) return 'No one else is here';
    if (second === undefined) return `${first} is in this call`;
    if (others.length === 0) return `${first} and ${second} are in this call`;
    return `${first}, ${second} and ${others.length} more are in this call`;
}
