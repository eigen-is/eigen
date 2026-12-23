// Quick look shows a picture's thumbnail until the picture has loaded, then the picture alone. The thumbnails of the
// pictures next to it load at once, those pictures only after it. A mail part shows its original file, so it loads none
// ahead. A film shows its thumbnail too.
import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import { subjectFromMailAttachment, subjectFromPath } from '@workspace/lib/file-subject';
import { DRIVE_MIME_DOC, DRIVE_TYPE_DOC } from '@workspace/lib/types/drive';
import type { FileSubject } from '@workspace/lib/types/file-subject';
import { drivePath } from '../../drive-path';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

// happy-dom loads no picture, so the tests say whether the browser holds it. Its windows share one class, so afterAll
// puts the getters back.
let held = false;
const imagePrototype = HTMLImageElement.prototype;
const real = {
    complete: Object.getOwnPropertyDescriptor(imagePrototype, 'complete'),
    naturalWidth: Object.getOwnPropertyDescriptor(imagePrototype, 'naturalWidth'),
    naturalHeight: Object.getOwnPropertyDescriptor(imagePrototype, 'naturalHeight'),
};
Object.defineProperty(imagePrototype, 'complete', { configurable: true, get: () => held });
Object.defineProperty(imagePrototype, 'naturalWidth', { configurable: true, get: () => 800 });
Object.defineProperty(imagePrototype, 'naturalHeight', { configurable: true, get: () => 600 });
beforeEach(() => {
    held = false;
});

const session = { user: { id: 'owner-1' } };
const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => session, useIsGuest: () => false }));
afterAll(() => {
    mock.module('@workspace/lib/auth', () => realAuth);
    for (const [name, descriptor] of Object.entries(real)) {
        if (descriptor) Object.defineProperty(imagePrototype, name, descriptor);
    }
});

const { act, createElement } = await import('react');
const { PreviewContext } = await import('../../../components/preview-provider/preview-context');
const { FilePreview } = await import('../../../components/drive/file-preview');

const photo = (id: string) =>
    subjectFromPath(drivePath({ id, name: `${id}.jpg`, mimeType: 'image/jpeg', thumbnail: `${id}.webp` }));
const doc = subjectFromPath(
    drivePath({ id: 'doc', name: 'Plan.eigendoc', type: DRIVE_TYPE_DOC, mimeType: DRIVE_MIME_DOC }),
);
const mailPhoto = (index: number) =>
    subjectFromMailAttachment('owner-1', 'message-1', index, {
        contentType: 'image/jpeg',
        filename: `${index}.jpg`,
        size: 4_000_000,
    });

const context = { openPreview: () => {}, updatePreview: () => {}, closePreview: () => {}, isPreviewOpen: true };

async function open(subject: FileSubject, siblings: FileSubject[]) {
    const noop = () => {};
    const preview = createElement(FilePreview, { subject, siblings, onClose: noop, onPrev: noop, onNext: noop });
    await renderInDocument(createElement(PreviewContext.Provider, { value: context }, preview));
}

// Every picture in the overlay, by the file it shows, a thumbnail as `a.webp`, with a mark on one the user can't see.
const pictures = () =>
    [...document.querySelectorAll<HTMLImageElement>('[data-slot="preview-lightbox"] img')].map((image) => {
        const file = image.src.match(/(?:thumb|file|attachment)\/([^/?]+)/)?.[1];
        return image.hidden || image.classList.contains('opacity-0') ? `(${file})` : file;
    });

async function fire(event: 'load' | 'error') {
    const image = [...document.querySelectorAll('[data-slot="preview-lightbox"] img:not([hidden])')].at(-1);
    await act(async () => image?.dispatchEvent(new Event(event)));
}

test('the thumbnails next to a picture load at once, and the pictures themselves once it has loaded', async () => {
    await open(photo('b'), [photo('a'), photo('b'), photo('c'), photo('d')]);
    expect(pictures()).toEqual(['b.webp', '(b)', '(a.webp)', '(c.webp)']);
    await fire('load');
    expect(pictures()).toEqual(['b', '(a.webp)', '(a)', '(c.webp)', '(c)']);
});

test('a picture next to it without a thumbnail loads nothing until then', async () => {
    const bare = subjectFromPath(drivePath({ id: 'bare', name: 'bare.jpg', mimeType: 'image/jpeg' }));
    await open(photo('a'), [photo('a'), bare]);
    expect(pictures()).toEqual(['a.webp', '(a)']);
    await fire('load');
    expect(pictures()).toEqual(['a', '(bare)']);
});

test('a picture the browser already holds shows without its thumbnail', async () => {
    held = true;
    await open(photo('a'), [photo('a')]);
    expect(pictures()).toEqual(['a']);
});

test('a picture and its thumbnail are decoded before they are drawn, as Firefox draws the empty box until then', async () => {
    await open(photo('a'), [photo('a')]);
    const images = [...document.querySelectorAll('[data-slot="preview-lightbox"] img')];
    expect(images.map((image) => image.getAttribute('decoding'))).toEqual(['sync', 'sync']);
});

test('a picture that fails to load leaves its thumbnail', async () => {
    await open(photo('a'), [photo('a'), photo('b')]);
    await fire('error');
    expect(pictures()).toEqual(['a.webp', '(a)', '(b.webp)']);
});

test('a document next to a picture never loads ahead', async () => {
    await open(photo('a'), [doc, photo('a'), doc]);
    await fire('load');
    expect(pictures()).toEqual(['a']);
});

test('a picture in a mail loads none ahead', async () => {
    await open(mailPhoto(1), [mailPhoto(0), mailPhoto(1), mailPhoto(2)]);
    await fire('load');
    expect(pictures()).toEqual(['1']);
});

test("a film shows the file's thumbnail until it can play", async () => {
    const film = drivePath({ id: 'film', name: 'film.mp4', mimeType: 'video/mp4', thumbnail: 'film.webp' });
    await open(subjectFromPath(film), []);
    expect(document.querySelector('video')?.getAttribute('poster')).toContain('/thumb/film.webp');
});
