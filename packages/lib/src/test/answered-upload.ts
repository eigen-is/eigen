// Holds the Drive uploads an editor sends until the test lets them land or fail, and lists what landed as the media
// folder's contents. A landed file keeps the name it was sent under, as the server keeps a name nothing in the folder
// has. The upload goes by XHR, which a fetch stub never sees, so this stands in for the request and leaves the rest of
// the upload path, such as the media resolver, real.

import type { Mock } from 'bun:test';
import { spyOn } from 'bun:test';
import type { DrivePath } from '../types/drive';

type Answer = 'lands' | 'fails' | 'is lost';

type AnsweredUploads = {
    // Each answers every upload on its way.
    land: () => void;
    fail: () => void;
    // The server stores the file, and the connection drops before its answer.
    lose: () => void;
    // What has landed.
    stored: DrivePath[];
    // How often the media folder was listed, and whether that fails for now.
    listing: { asked: number; fails: boolean };
    // Answers every fetch: the media folder's listing with what has landed, and any other request through `otherwise`.
    answerFetch: (otherwise?: (url: string, init?: RequestInit) => Promise<Response>) => Mock<typeof fetch>;
};

// Call after happy-dom is installed: the stand-in extends its XMLHttpRequest. The media folder's id is `media`.
export function answerUploads(path: DrivePath): AnsweredUploads {
    const stored: DrivePath[] = [];
    const listing = { asked: 0, fails: false };
    let waiting: ((answer: Answer) => void)[] = [];
    class AnsweredUpload extends XMLHttpRequest {
        public override status = 0;
        public override responseText = '';

        public override send(body: unknown) {
            const file = body instanceof FormData ? body.get('file') : null;
            if (!(file instanceof File)) throw new Error('an upload sends a file');
            const { name } = file;
            waiting.push((answer) => {
                const row = { ...path, id: `id-${name}`, name, parentId: 'media', mimeType: 'image/png' };
                if (answer !== 'fails') stored.push(row);
                if (answer === 'is lost') {
                    this.onerror?.call(this, new ProgressEvent('error'));
                    return;
                }
                this.status = answer === 'lands' ? 200 : 507;
                this.responseText = JSON.stringify(answer === 'lands' ? [row] : { message: 'The drive is full' });
                this.onload?.call(this, new ProgressEvent('load'));
            });
        }

        public override getResponseHeader() {
            return 'application/json';
        }
    }
    globalThis.XMLHttpRequest = AnsweredUpload;
    const answerAll = (answer: Answer) => () => {
        const uploads = waiting;
        waiting = [];
        for (const upload of uploads) upload(answer);
    };
    const answerFetch: AnsweredUploads['answerFetch'] = (otherwise = async () => Response.json(null)) => {
        const answer = async (request: RequestInfo | URL, init?: RequestInit) => {
            const url = request instanceof Request ? request.url : String(request);
            if (!url.endsWith('/folder/media')) return otherwise(url, init);
            listing.asked++;
            return listing.fails
                ? Response.json({ message: 'The storage does not answer' }, { status: 503 })
                : Response.json(stored);
        };
        return spyOn(globalThis, 'fetch').mockImplementation(Object.assign(answer, { preconnect: fetch.preconnect }));
    };
    return {
        land: answerAll('lands'),
        fail: answerAll('fails'),
        lose: answerAll('is lost'),
        stored,
        listing,
        answerFetch,
    };
}
