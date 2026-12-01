// The entry of the worker that holds an editor's workbook: it hands each message to the body and then queues a tick,
// so a recalc starts only once the messages that were waiting have landed. A throw here reaches the Session as the
// worker's error, and the tab loads the document again in a new worker.

import type { ToWorker } from './book-worker';
import { BookWorker } from './book-worker';

const body = new BookWorker((message, transfer) => postMessage(message, { transfer }));
const tick = new MessageChannel();
tick.port1.onmessage = () => body.recalc();
self.onmessage = ({ data }: MessageEvent<ToWorker>) => {
    body.take(data);
    tick.port2.postMessage(null);
};
