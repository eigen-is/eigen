// The drive read hooks, rendered against a stubbed transport. The preview hooks pin what the treaty makes of a
// payload: a contact's birthday reaches ContactDetailCard's formatDateOnly, which splits a string, an .ics bound
// and a title stay strings too, and only an .eml's `date` is a Date.
import { describe, expect, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { installHappyDom } from '../../../happy-dom';

// react-dom needs a DOM to render the hooks into.
installHappyDom();

// biome-ignore lint/suspicious/noExplicitAny: test-only globalThis injection
const g = globalThis as any;

// The real treaty, so the reviver the hook reads through is the one under test.
const emlPayload = {
    subject: 'Engine notes',
    from: { value: [{ name: 'Ada Lovelace', address: 'ada@example.com' }], text: 'ada@example.com' },
    to: null,
    cc: null,
    date: '2026-08-15T10:30:00.000Z',
    html: null,
    text: 'The engine weaves patterns.',
    attachments: [],
    remainingAttachments: 0,
};
const payload = {
    cards: [
        {
            contact: {
                id: '',
                etag: '',
                firstName: 'Ada',
                lastName: 'Lovelace',
                email: ['ada@example.com'],
                phone: [],
                birthday: '1990-01-01',
            },
            categories: ['Work'],
        },
    ],
    dropped: 0,
    total: 1,
};
const icsPayload = {
    method: 'REQUEST',
    events: [
        {
            uid: 'uid-1',
            title: '2026-09-20',
            description: null,
            location: null,
            start: '2026-09-20',
            end: '2026-09-21',
            allDay: true,
            timezone: null,
            rrule: null,
            status: 'confirmed',
            organizer: null,
            attendees: [],
            remainingAttendees: 0,
        },
    ],
    dropped: 0,
    total: 1,
};
// The media folder's listing as the server holds it right now; a test edits it between fetches, or fails them.
const folder: { listing: { id: string; name: string }[]; fetches: number; failing: boolean } = {
    listing: [],
    fetches: 0,
    failing: false,
};
// How often the transform runner still refuses a text preview.
let busyAnswers = 0;
g.fetch = async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes('/folder/')) {
        folder.fetches++;
        if (folder.failing) return Response.json({ message: 'unavailable' }, { status: 503 });
        return Response.json(folder.listing);
    }
    if (url.includes('text-preview')) {
        if (busyAnswers-- > 0) return Response.json({ message: 'busy' }, { status: 503 });
        return Response.json({ mode: 'eigendoc', body: '<p>Engine notes</p>' });
    }
    if (url.includes('eml-preview')) return Response.json(emlPayload);
    if (url.includes('ics-preview')) return Response.json(icsPayload);
    return Response.json(payload);
};

// Render one read hook and hand back its settled result.
async function settled<T extends { data: unknown }>(useHook: () => T): Promise<T> {
    const { act, createElement } = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { QueryClientProvider } = await import('@tanstack/react-query');

    const seen: { latest: T | null } = { latest: null };
    function Harness() {
        seen.latest = useHook();
        return null;
    }
    const container = document.createElement('div');
    const root = createRoot(container);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
    await act(async () => {
        root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(Harness, null)));
    });

    // The query resolves off a microtask and re-renders on a scheduled batch, so let it land.
    while (!seen.latest?.data) {
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
    }
    const latest = seen.latest;
    await act(() => root.unmount());
    return latest;
}

describe('useTextPreview', () => {
    test('a preview refused while the server is busy comes after all', async () => {
        const { useTextPreview } = await import('../../../../core/drive/hooks/reads');
        busyAnswers = 3;
        const result = await settled(() => useTextPreview('owner-1', 'm1', 'p1', new Date(1), true));
        expect(result.data?.body).toBe('<p>Engine notes</p>');
    });
});

describe('useVCardPreview', () => {
    test('serves a card birthday as the date-only string it is, never a Date', async () => {
        const { useVCardPreview } = await import('../../../../core/drive/hooks/reads');
        const result = await settled(() => useVCardPreview('owner-1', 'm1', 'p1', new Date(1), 1024));

        // The annotation is the type assertion: Eden carries the route's return type to the hook, so a
        // Date on the wire — or a payload that stopped being the preview's — fails `bun run typecheck`.
        const birthday: string | undefined = result.data?.cards[0]?.contact.birthday;
        expect(birthday).toBe('1990-01-01');
        expect(birthday).not.toBeInstanceOf(Date);
    });
});

describe('useEmlPreview', () => {
    test('serves the message date as a Date', async () => {
        const { useEmlPreview } = await import('../../../../core/drive/hooks/reads');
        const result = await settled(() => useEmlPreview('owner-1', 'm1', 'p1', new Date(1), 1024));

        const date: Date | null | undefined = result.data?.date;
        expect(date).toEqual(new Date('2026-08-15T10:30:00.000Z'));
        expect(result.data?.subject).toBe('Engine notes');
    });
});

describe('useIcsPreview', () => {
    test('serves an all-day bound, and a date-shaped title, as the strings they are', async () => {
        const { useIcsPreview } = await import('../../../../core/drive/hooks/reads');
        const result = await settled(() => useIcsPreview('owner-1', 'm1', 'p1', new Date(1), 1024));

        const event = result.data?.events[0];
        const start: string | undefined = event?.start;
        expect(start).toBe('2026-09-20');
        expect(start).not.toBeInstanceOf(Date);
        expect(event?.title).toBe('2026-09-20');
        expect(event?.title).not.toBeInstanceOf(Date);
    });
});

describe('useFolderLookup', () => {
    type Lookup = ReturnType<typeof import('../../../../core/drive/hooks/reads').useFolderLookup>;

    // Mounts the lookup and asks for `names` during render, as an image renderer does.
    async function mountLookup(folderId: string | null) {
        const { act, createElement } = await import('react');
        const { createRoot } = await import('react-dom/client');
        const { QueryClientProvider } = await import('@tanstack/react-query');
        const { useFolderLookup } = await import('../../../../core/drive/hooks/reads');

        const seen: { lookup: Lookup | null; names: string[] } = { lookup: null, names: [] };
        function Harness() {
            const lookup = useFolderLookup('owner-1', 'm1', folderId);
            for (const name of seen.names) lookup.findByName(name);
            seen.lookup = lookup;
            return null;
        }
        const root = createRoot(document.createElement('div'));
        // The folder query sets its own retry; no delay lets a failed fetch settle within a flush.
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
        const render = () =>
            act(async () => {
                root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(Harness, null)));
            });
        // Lets the queued refetch run and the re-render it causes land.
        const flush = async () => {
            for (let i = 0; i < 10; i++) {
                await act(async () => {
                    await new Promise((resolve) => setTimeout(resolve, 0));
                });
            }
        };
        await render();
        await flush();
        return {
            lookup: (): Lookup => {
                if (!seen.lookup) throw new Error('lookup never rendered');
                return seen.lookup;
            },
            ask: async (...names: string[]) => {
                seen.names = names;
                await render();
                await flush();
            },
            invalidate: async () => {
                await act(() => queryClient.invalidateQueries());
                await flush();
            },
            unmount: () => act(() => root.unmount()),
        };
    }

    test('a name still absent once its refetch settles reads missing', async () => {
        folder.listing = [];
        const harness = await mountLookup('media-1');
        await harness.ask('gone.png');
        expect(harness.lookup().isMissing('gone.png')).toBe(true);
        await harness.unmount();
    });

    test('a name the refetch brings reads present', async () => {
        folder.listing = [];
        const harness = await mountLookup('media-1');
        folder.listing = [{ id: 'p-new', name: 'new.png' }];
        await harness.ask('new.png');
        expect(harness.lookup().isMissing('new.png')).toBe(false);
        expect(harness.lookup().findByName('new.png')).toMatchObject({ id: 'p-new' });
        await harness.unmount();
    });

    test('a missing name that appears later clears', async () => {
        folder.listing = [];
        const harness = await mountLookup('media-1');
        await harness.ask('late.png');
        expect(harness.lookup().isMissing('late.png')).toBe(true);
        folder.listing = [{ id: 'p-late', name: 'late.png' }];
        await harness.invalidate();
        expect(harness.lookup().isMissing('late.png')).toBe(false);
        await harness.unmount();
    });

    test('a refetch that fails marks nothing missing', async () => {
        folder.listing = [];
        folder.fetches = 0;
        const harness = await mountLookup('media-1');
        folder.failing = true;
        await harness.ask('unknown.png');
        // The listing, then the refetch the unknown name asked for and its one retry.
        expect(folder.fetches).toBe(3);
        expect(harness.lookup().isMissing('unknown.png')).toBe(false);
        folder.failing = false;
        await harness.unmount();
    });

    test('while the folder id is unknown, nothing reads missing and nothing is fetched', async () => {
        folder.listing = [];
        folder.fetches = 0;
        const harness = await mountLookup(null);
        await harness.ask('any.png');
        expect(harness.lookup().isMissing('any.png')).toBe(false);
        expect(folder.fetches).toBe(0);
        await harness.unmount();
    });
});
