// The JSON.parse reviver that turns the API's timestamps back into Dates. A value becomes a Date only when it has
// the exact shape Date's toJSON writes and sits under a key named as a timestamp, so a title or a birthday that
// reads as a date stays the string it is. Whatever parses JSON our own code wrote Dates into passes it to
// JSON.parse, such as the file upload, which reads its reply without the treaty. A treaty, such as the browser's or
// the soak's, reads every reply through parseJsonReply here.

const TO_JSON_SHAPE = /^(\d{4}|[+-]\d{6})-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const TIMESTAMP_KEY = /(At|Time)$|^(at|date)$/;

export function reviveTimestamp(key: string, value: unknown): unknown {
    return typeof value === 'string' && TIMESTAMP_KEY.test(key) && TO_JSON_SHAPE.test(value) ? new Date(value) : value;
}

// A treaty's onResponse, beside parseDate: false. Eden would make a Date of any string that reads as one, a title
// included, so JSON is parsed here instead. Eden takes a hook's answer as the data before it looks at the status, so a
// refusal is left for Eden to read.
export async function parseJsonReply(copy: Response): Promise<unknown> {
    if (copy.ok && copy.headers.get('content-type')?.split(';')[0] === 'application/json') {
        return JSON.parse(await copy.text(), reviveTimestamp);
    }
    // Eden hands over a clone, which would buffer the body beside the original until someone reads or cancels it.
    copy.body?.cancel().catch(() => {});
    return undefined;
}
