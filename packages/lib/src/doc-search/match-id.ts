// The id of a find match in a text editor, such as the Docs or Drive editor: its `from:to` positions, so the id
// resolves from the string alone. The find controllers build it per match and parse it back on reveal and replace.

export function matchId(from: number, to: number): string {
    return `${from}:${to}`;
}

// An edit since the search can leave an id out of range, where the editors' own selection calls would throw.
export function parseMatchId(id: string, size: number): { from: number; to: number } | null {
    const [from, to] = id.split(':').map(Number);
    if (!Number.isInteger(from) || !Number.isInteger(to)) return null;
    if (from < 0 || to <= from || to > size) return null;
    return { from, to };
}
