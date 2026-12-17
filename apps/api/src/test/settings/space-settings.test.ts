import { afterEach, beforeAll, describe, expect, setSystemTime, test } from 'bun:test';
import { AWAY_REPLY_HTML_MAX_LENGTH } from '@workspace/lib/constants/mail';
import { DRIVE_SORT_KEYS } from '@workspace/lib/types/drive-view';
import type { AwayReply, UserSettings } from '@workspace/lib/types/settings';
import { THEMES } from '@workspace/lib/types/settings';
import type { TestContext } from '../setup';
import { assertJson, authedRequest, getTestContext } from '../setup';

describe('Space settings', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    // Takes any object, so a test can send a value the settings type refuses.
    function putSettings(body: object): Promise<Response> {
        return authedRequest(ctx.charlie.user.sessionToken, `/space/${ctx.charlie.user.id}/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    }

    test('the settings and a save answer without the mounts', async () => {
        const saved = await assertJson<UserSettings>(await putSettings({ celebrations: true }));
        const read = await assertJson<UserSettings>(
            await authedRequest(ctx.charlie.user.sessionToken, `/space/${ctx.charlie.user.id}/settings`),
        );
        expect(saved.mounts).toBeUndefined();
        expect(read.mounts).toBeUndefined();
    });

    test('celebrations round-trips, and a save of another field keeps it', async () => {
        expect((await putSettings({ celebrations: false })).status).toBe(200);
        expect((await putSettings({ theme: 'dark' })).status).toBe(200);
        const settings = await assertJson<UserSettings>(
            await authedRequest(ctx.charlie.user.sessionToken, `/space/${ctx.charlie.user.id}/settings`),
        );
        expect(settings.celebrations).toBe(false);
        expect(settings.theme).toBe('dark');
    });

    test('a docs text width round-trips beside the other settings, and an unknown one is refused', async () => {
        expect((await putSettings({ docsView: { textWidth: 'wide' } })).status).toBe(200);
        expect((await putSettings({ celebrations: true })).status).toBe(200);
        const settings = await assertJson<UserSettings>(
            await authedRequest(ctx.charlie.user.sessionToken, `/space/${ctx.charlie.user.id}/settings`),
        );
        expect(settings.docsView).toEqual({ textWidth: 'wide' });

        expect((await putSettings({ docsView: { textWidth: 'huge' } })).status).toBe(422);
    });

    test("a phone's calendar view and a computer's are kept apart, and an unknown view is refused", async () => {
        expect((await putSettings({ calendarView: { desktop: 'month' } })).status).toBe(200);
        expect((await putSettings({ calendarView: { phone: 'schedule' } })).status).toBe(200);
        const settings = await assertJson<UserSettings>(
            await authedRequest(ctx.charlie.user.sessionToken, `/space/${ctx.charlie.user.id}/settings`),
        );
        expect(settings.calendarView).toEqual({ desktop: 'month', phone: 'schedule' });

        expect((await putSettings({ calendarView: { desktop: 'year' } })).status).toBe(422);
    });

    test('a save of one drive view field keeps the stored sort key', async () => {
        expect((await putSettings({ driveView: { mode: 'grid', sortKey: 'size' } })).status).toBe(200);
        expect((await putSettings({ driveView: { mode: 'list' } })).status).toBe(200);
        const settings = await assertJson<UserSettings>(
            await authedRequest(ctx.charlie.user.sessionToken, `/space/${ctx.charlie.user.id}/settings`),
        );
        expect(settings.driveView).toEqual({ mode: 'list', sortKey: 'size' });
    });

    test('every theme and drive sort key the pickers list is taken, and others are refused', async () => {
        for (const { value } of THEMES) expect((await putSettings({ theme: value })).status).toBe(200);
        for (const sortKey of DRIVE_SORT_KEYS) expect((await putSettings({ driveView: { sortKey } })).status).toBe(200);
        expect((await putSettings({ theme: 'sepia' })).status).toBe(422);
        expect((await putSettings({ driveView: { sortKey: 'color' } })).status).toBe(422);
    });

    describe('the away reply', () => {
        const DAY = 24 * 60 * 60 * 1000;
        const NOW = new Date('2026-12-17T10:00:00Z').getTime();

        afterEach(() => {
            setSystemTime();
        });

        async function awayReply(): Promise<AwayReply | undefined> {
            const settings = await assertJson<UserSettings>(
                await authedRequest(ctx.charlie.user.sessionToken, `/space/${ctx.charlie.user.id}/settings`),
            );
            return settings.email?.awayReply;
        }

        const saveReply = (reply: object) => putSettings({ email: { awayReply: reply } });

        test('saves, and a save of one field keeps the others', async () => {
            setSystemTime(NOW);
            const reply = { on: true, start: NOW, end: NOW + 3 * DAY, html: '<p>Away</p>' };
            expect((await saveReply(reply)).status).toBe(200);
            expect((await saveReply({ end: NOW + 5 * DAY })).status).toBe(200);
            expect(await awayReply()).toEqual({ ...reply, end: NOW + 5 * DAY, since: NOW });
        });

        test('turning it off alone keeps the message, and a null end clears the date', async () => {
            expect((await saveReply({ on: true, end: NOW + DAY, html: '<p>Kept</p>' })).status).toBe(200);
            expect((await saveReply({ on: false })).status).toBe(200);
            expect(await awayReply()).toMatchObject({ on: false, html: '<p>Kept</p>' });

            expect((await saveReply({ end: null })).status).toBe(200);
            expect((await awayReply())?.end).toBeNull();
        });

        test('turning it on stamps the time, and an edit while it runs keeps that time', async () => {
            expect((await saveReply({ on: false })).status).toBe(200);
            setSystemTime(NOW + DAY);
            expect((await saveReply({ on: true, end: null })).status).toBe(200);
            setSystemTime(NOW + 2 * DAY);
            expect((await saveReply({ html: '<p>Edited</p>' })).status).toBe(200);
            expect((await awayReply())?.since).toBe(NOW + DAY);
        });

        test('saving an ended reply again starts it anew', async () => {
            setSystemTime(NOW);
            expect((await saveReply({ on: true, start: null, end: NOW + DAY })).status).toBe(200);
            setSystemTime(NOW + 2 * DAY);
            expect((await saveReply({ end: NOW + 4 * DAY })).status).toBe(200);
            expect((await awayReply())?.since).toBe(NOW + 2 * DAY);
        });

        // Moving the first day earlier must not reach back before the save: a sender from before it is not answered yet.
        test('an edit of a reply that starts later moves the time', async () => {
            setSystemTime(NOW);
            expect((await saveReply({ on: true, start: NOW + 2 * DAY, end: null })).status).toBe(200);
            setSystemTime(NOW + DAY);
            expect((await saveReply({ start: NOW })).status).toBe(200);
            expect((await awayReply())?.since).toBe(NOW + DAY);
        });

        test('a time the browser sends is not stored', async () => {
            setSystemTime(NOW);
            expect((await saveReply({ on: true, start: null, end: null })).status).toBe(200);
            setSystemTime(NOW + DAY);
            expect((await saveReply({ since: 5 })).status).toBe(200);
            expect((await awayReply())?.since).toBe(NOW);
        });

        test('a day past the last date there is is refused', async () => {
            expect((await saveReply({ start: 8.64e15 + 1 })).status).toBe(422);
            expect((await saveReply({ end: 8.64e15 + 1 })).status).toBe(422);
        });

        test('turning it on without a message is refused, and off it saves without one', async () => {
            expect((await saveReply({ on: false, html: ' <p> </p> ' })).status).toBe(200);
            expect((await saveReply({ on: true })).status).toBe(400);
            expect((await saveReply({ on: true, html: '<p>Back soon</p>' })).status).toBe(200);
            expect((await saveReply({ html: '' })).status).toBe(400);
            expect(await awayReply()).toMatchObject({ on: true, html: '<p>Back soon</p>' });
        });

        test('a message over the limit is refused', async () => {
            const html = 'a'.repeat(AWAY_REPLY_HTML_MAX_LENGTH + 1);
            expect((await saveReply({ html })).status).toBe(422);
        });
    });
});
