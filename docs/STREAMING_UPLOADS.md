# Streaming Uploads

> **TLDR:** Every Drive upload, one file or many, is one `POST /drive/:ownerId/:mountId/file/:pathId` whose body Eigen's own streaming multipart parser reads (`apps/api/src/lib/multipart/`). Each file streams from the wire into a mount temp file, hashed chunk by chunk as it arrives, and then moves into storage. Memory stays constant whatever the file size, so `maxUploadSizeMB` is a policy knob, not a memory knob. The size limit holds per file and cuts the request off mid-stream.

Uploads come from Drive's upload dialog and drag and drop, from an image an editor puts in its document's `media/` folder ([MEDIA-REFERENCES.md](MEDIA-REFERENCES.md)), and from chat and comment attachments. Each lands in a mount, one drive of a Home over local disk or an S3 bucket ([STORAGE.md § A mount is a paths table](STORAGE.md#a-mount-is-a-paths-table-over-one-of-three-backends)). On its way in, an upload meets the quota, which sets how large each file may be ([QUOTA.md](QUOTA.md)), and file history, which tells the folder's watchers ([FILE-HISTORY.md](FILE-HISTORY.md)).

## Elysia never reads the upload body

The route declares `parse: 'none'`, so Elysia leaves the request body alone and `Drive.uploadFiles` hands it to the parser. The client appends every file as a `file` field of one `FormData` and posts it once by XHR (`uploadFiles` in `packages/lib/src/core/drive/upload.ts`), which reports progress and can be cancelled. Before any byte is read, the route computes the size limit with `getUploadMaxSize` ([QUOTA.md](QUOTA.md)). A mount that is already full answers 507 without reading the body.

Mail draft attachments (`Mail.uploadDraftAttachment`, `apps/api/src/lib/mail/mail-domain.ts`) use the same parser and the same writer.

## Each file part streams to a temp file

The parser yields flat events: `part` with the parsed headers, `chunk` with body bytes as they arrive, and `end` with the part's size. `streamFilesToTemp` (`apps/api/src/lib/drive/streaming.ts`) gives each file part a random UUID in the mount's `tmp/` and hands its bytes (`readPartBody`) to `writeTempWithHash`, which feeds an incremental sha256 on the way. A chunk is a view into the network buffer, so it must be consumed before the next event.

Memory is constant. Each upload in flight holds the chunk it is writing. The parser holds back at most a part's headers (8 KiB at most) and a possible partial boundary at a chunk's tail.

Then `finalizeUpload` (`apps/api/src/lib/drive/upload.ts`) moves each temp into storage and writes its row. It records one history row per file, but `Drive.uploadFiles` notifies watchers once per batch, tagged with the parent folder, so a hundred files are one notification ([FILE-HISTORY.md](FILE-HISTORY.md)). From there one function owns the temp, `commitFromTemp` in the same file, as it does for the other writes of new bytes, such as an overwrite, an inline save or a WebDAV PUT: a failed commit removes the temp at once, and after a commit the thumbnail job reads it in the background and removes it when it is done. An empty file gets no thumbnail, and that job only removes the temp. A caller of `commitFromTemp` never removes one. A copy is the exception: `copyFile` in `lib/mount/copy.ts` writes each file through a temp of its own and removes it once the file is written, and the copied thumbnail comes along instead of a new one. A failed commit removes only its own temp, the other files of the request still land and their watchers hear of them, and then the request answers with the first failure. A parse error, a 413 or a full disk while the files stream in removes every temp of the request (`streamFilesToTemp` in `lib/drive/streaming.ts`).

The files of one request commit 32 at a time (`COMMITS_AT_ONCE` in `apps/api/src/lib/drive/drive.ts`), and each gives the event loop a turn before the next takes its place, so at most 32 end between two turns. Reading the body gives a turn after each file too. Without the bound every file's next step was queued already when the last one ended, and 1,000 small files on a local disk held up every other request for 1.2 to 1.9 s of a 2.2 s finish. The bound is 32 because of S3, where each file waits for the network. For 1,000 files at 50 ms per PUT the finish takes 14 s at 4, 7.2 s at 8, 3.8 s at 16, 2.2 s at 32 and 1.9 s without a bound. A local disk needs only 4, as the CPU is the limit there, and 32 costs it a longest gap of about 90 ms instead of 15 ms. All measured on a dev Mac at a load of 6 to 9, the S3 server a fake one. On the running API, at a load of 13 to 17, the longest another request waited during an upload of 3,000 files on a local disk went from 5.5 s to 0.25 s, in about the same total time.

Accepted: the bound holds per request, so four uploads at once end up to 128 files between two turns. One bound for a mount would let a bucket that hangs hold up every other upload to it, as a PUT has no time limit ([KNOWN-ISSUES.md](KNOWN-ISSUES.md#storage-versions-and-collaboration)). Reopen if many people upload at once and the server lags.

Accepted: the server drops a request that sends nothing for 200 s, and the finish of an upload sends nothing. So an upload of 1,000 files whose PUTs take more than about 6 s each reads as failed, while its files still land. The bulk routes lift that timeout, but an upload doesn't: while the body comes in, a client that died would then hold the home and its temp files. Reopen if people report such uploads, by lifting it once the body is read.

## One function writes every stream to a temp file, as Bun's writer hides a full disk

`writeTempWithHash` (`apps/api/src/lib/storage/deadline.ts`) is the only code in the API that writes a file through Bun's `FileSink`. A `FileSink` tells of a failed write only in the promise of the `write()` or `flush()` that made it. A small chunk stays in its buffer, and Bun writes that out by itself in a later turn of the event loop and drops the error. The later calls, `end()` included, can then all succeed, while the file is cut short and its size and hash describe bytes that never reached the disk. So each chunk is written, flushed and awaited before the next is read. The failure stops the source, for an upload the request body, and the caller removes the partial temp and writes no row. The temp path must be new or empty, because the sink doesn't truncate a file it finds.

A new write of a stream goes through this function. Two other ways report the error: `handle.write` or `handle.appendFile` on a `node:fs` file handle, awaited chunk by chunk, and `createWriteStream` in a `pipeline`. `writeFile` with an async iterable loses it, both on a file handle and as `fs.promises.writeFile`. The tests fill the disk with `whileDiskFull` (`apps/api/src/test/full-disk-test-helpers.ts`).

## The size limit holds per file and cuts the request off mid-stream

The parser's `maxFileSize` throws before it yields the chunk that would cross the limit, so no more of the body is read. The request answers 413 and every temp of that request is removed. It answers 413 even when the limit came from the remaining quota rather than the server's cap.

The limit is per file part. Every part of a multi-file upload may use the whole remaining quota, so a batch can end past the mount's quota: quotas are a soft limit ([QUOTA.md](QUOTA.md)). The server's own `maxRequestBodySize` is `MAX_REQUEST_BODY_BYTES` (1 GiB, `packages/lib/src/constants/mount.ts`), a backstop under the parser.

An upload is not resumable. A dropped connection starts over.

## A body over 1 MiB takes a login, and only a route that reads its own takes more than 32 MiB

Elysia and better-auth read a body whole and parse it on the event loop before any login check, so one large JSON body from a stranger would hold up everyone. The cost depends on the shape as much as the size: 32 MiB of distinct keys take 1.4 s of CPU, 1 MiB takes 30 ms. So a hook in `app.ts` judges a body by its headers, before a byte is read: over 1 MiB it needs a session (401), over 32 MiB it is refused (413), and a chunked body, which names no length, is refused too (411).

`OWN_BODY_LIMIT` there lists the routes the hook leaves alone: those that read their own body after their own login check, such as an upload, a backup archive, SCIM and all of DAV, and the local mail server's delivery, which Postfix limits to 25 MB. A new route that streams a large body needs `parse: 'none'` and a place in that list; without the place it answers 413.

The list only holds because `app.ts` sets `systemRouter: false`. Bun's own router matches the path as sent, while a hook reads it resolved, so `/editor/%2e%2e/dav/x/content` ran an editor route that the hook took for DAV. Caddy passes `%2e%2e` on. Accepted: a path param with a broken `%`, such as `/calendar/%zz/calendars`, reaches a route as `null` and mostly answers 500, where Bun's router made it text. Reopen if a real client sends one.

Accepted: a raw `#` in the path ends it for the hook but not for the router, so `POST /drive/o/m/file/x#/import-from-drive` has its body, up to 1 GiB, parsed without a login, which can hold up the server. Caddy passes a `#` on as `%23`, so only a program that reaches the API's own port can do it, and the API has no host port by default. Reopen if that port is ever published beyond `127.0.0.1` ([SELF-HOSTING.md](SELF-HOSTING.md#docker-composeoverrideyml)).

An app's PATCH always sends a body, `{}` if it has nothing to say: a browser names no length on an empty one, and over HTTP/3 a proxy may then send it chunked, which answers 411.

Accepted: anyone signed in, a guest included, can hold up the server for up to about three seconds, depending on the machine, with each 32 MiB body made for it. A smaller limit for guests would still have to let a guest save a 5 MB text file, so it would shorten the wait and not end it. Reopen if someone does it on a real server.

Accepted: an avatar over 32 MiB is refused even where `maxUploadSizeMB` is higher, since Elysia parses that form. Reopen if someone needs a larger one.

## A crashed upload's temp is swept at the next mount init

The mount's startup `tmp/` sweep ([SYNC.md § A crash temp is adopted and re-synced](SYNC.md#a-crash-temp-is-adopted-and-re-synced)) clears the partials an interrupted upload leaves behind. Upload temps have random names, so the sweep's one exception, a document's crash temp named after its row, never covers them.

## A plain file goes to the bucket in the request

`createFileFromTemp` calls `uploadFromTemp`, which PUTs the temp file (`storage.write(key, Bun.file(tempPath))`) on every backend. Unlike a container database it takes no queue, so on an `s3` mount the request waits for the bucket, with no ceiling on that PUT ([KNOWN-ISSUES.md](KNOWN-ISSUES.md#storage-versions-and-collaboration)). Bun's `S3Client` sends a body over 5 MiB as a multipart upload. An interrupted one stays in the bucket until the lifecycle rule's abort of incomplete uploads removes it ([SYNC.md](SYNC.md#the-bucket-needs-versioning-and-a-noncurrent-version-expiry-rule)).

## The parser is ours

`apps/api/src/lib/multipart/` derives from `@mjackson/multipart-parser` (MIT) but yields body bytes as events instead of buffering each part whole. Upstream buffers on purpose, because its earlier per-part body stream deadlocked with its synchronous generator design. The flat event shape sidesteps that. It has no dependencies and supports exactly one case: a `multipart/form-data` body as a browser, fetch or curl writes it, read from a web `ReadableStream` on Bun. It refuses a boundary over 70 characters, the RFC 2046 limit, with a 400, because the search for the boundary can cost its length for every byte of the body, all on the event loop.

## See also

- [QUOTA.md](QUOTA.md): how the upload limit is computed
- [SYNC.md](SYNC.md): the queued uploads of container databases
- [STORAGE.md](STORAGE.md): mounts and backends
