// useAddTeamMembers for a dialog's test, without the server: each add goes to `run`, and is pending until that ends.
// Both changes land within one `act`, where a real mutation tells its component from the next task on.
import { useState } from 'react';

export type Add = { teamId: string; userIds: string[] };

export function useStubbedAdd(run: (add: Add) => Promise<void>) {
    const [isPending, setPending] = useState(false);
    const mutate = async (add: Add, { onSettled }: { onSettled?: () => void }) => {
        setPending(true);
        await run(add);
        setPending(false);
        onSettled?.();
    };
    return { isPending, mutate };
}
