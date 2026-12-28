// Holds the Drive uploads an editor sends until the test lets them land or fail. A landed file keeps the name it was
// sent under, as the server keeps a name nothing in the folder has. The upload goes by XHR, which a fetch stub never
// sees, so this stands in for the request and leaves the rest of the upload path, such as the media resolver, real.

import type { DrivePath } from '@workspace/lib/types/drive';

type AnsweredUploads = {
    // Each answers every upload on its way.
    land: () => void;
    fail: () => void;
    // What has landed, which a test can answer the media folder's listing with.
    stored: DrivePath[];
};

// Call after happy-dom is installed: the stand-in extends its XMLHttpRequest.
export function answerUploads(path: DrivePath): AnsweredUploads {
    const stored: DrivePath[] = [];
    let waiting: ((lands: boolean) => void)[] = [];
    class AnsweredUpload extends XMLHttpRequest {
        public override status = 0;
        public override responseText = '';

        public override send(body: unknown) {
            const file = body instanceof FormData ? body.get('file') : null;
            if (!(file instanceof File)) throw new Error('an upload sends a file');
            const { name } = file;
            waiting.push((lands) => {
                const row = { ...path, id: `id-${name}`, name, parentId: 'media', mimeType: 'image/png' };
                if (lands) stored.push(row);
                this.status = lands ? 200 : 507;
                this.responseText = JSON.stringify(lands ? [row] : { message: 'The drive is full' });
                this.onload?.call(this, new ProgressEvent('load'));
            });
        }

        public override getResponseHeader() {
            return 'application/json';
        }
    }
    globalThis.XMLHttpRequest = AnsweredUpload;
    const answer = (lands: boolean) => () => {
        const uploads = waiting;
        waiting = [];
        for (const upload of uploads) upload(lands);
    };
    return { land: answer(true), fail: answer(false), stored };
}
