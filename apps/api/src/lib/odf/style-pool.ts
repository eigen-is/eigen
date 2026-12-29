// The automatic styles a writer makes as it walks its document. OpenDocument has no look on the text or the cell
// itself, only the name of a style, so each new look needs one. Equal looks share one style, which keeps a file of
// many cells or words small.

export type StylePool = {
    // The name of the style that `write` gives for a name. The prefix, such as P for a paragraph, numbers its own.
    use(prefix: string, write: (name: string) => string): string;
    // Every style made, in the order of first use.
    xml(): string;
};

// `mark` opens each name, such as the M of LibreOffice's own names in styles.xml, for a pool whose names must differ from
// those of another part of the file.
export function stylePool(mark = ''): StylePool {
    const names = new Map<string, string>();
    const counts = new Map<string, number>();
    const written: string[] = [];
    return {
        use: (prefix, write) => {
            const look = write('');
            const known = names.get(look);
            if (known) return known;
            const count = (counts.get(prefix) ?? 0) + 1;
            counts.set(prefix, count);
            const name = `${mark}${prefix}${count}`;
            names.set(look, name);
            written.push(write(name));
            return name;
        },
        xml: () => written.join(''),
    };
}
