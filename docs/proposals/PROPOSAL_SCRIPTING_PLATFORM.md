# Proposal: scripts, and agents that write them

This proposal lets a program work in Eigen on a person's behalf: first scripts they write themselves, and then an AI agent they already use, such as Claude, which writes and runs scripts for them.

**Status:** not started. [ROADMAP-POST-1.md](../ROADMAP-POST-1.md) has its row. Rewritten on 2026-12-12 after a study of QuickJS, a check of the collab code and a cold review, and it replaces the Deno design. On that day the owner chose MCP and scripting, dropped the proposal for AI features inside Eigen, and agreed to QuickJS. The owner also ruled that a script acts as another user, that an agent is nothing special but an author of scripts, that the server refuses an edit when rows moved since the script read them, and that an agent works only through scripts, even though it then waits for the sandbox. On 2026-12-13 the owner ruled that every script runs on the server, also one a person starts from inside a document, and that several may run at once, with a number the admin sets. On 2026-12-17 the owner agreed to [scripts kept inside a document](#a-document-can-hold-scripts-of-its-own) in phase 1, and to [a chat sidebar](#later-a-chat-sidebar) later, which changes the ruling that Eigen calls no model. What a script looks like is in a supplement, [PROPOSAL_SCRIPTING_API.md](PROPOSAL_SCRIPTING_API.md). The rest is a recommendation, and [§ Choices for the owner](#choices-for-the-owner) lists what needs a yes. What it says about the code was true on 2026-12-12: verify it before building on it.

> **TLDR**: A script is a JavaScript file, in Drive or inside a document, that acts as another user. A person starts it from Drive or from inside a document, and it always runs on the server. It calls a list of actions, such as "search", "read a sheet" and "create an event", with its person's rights, narrowed by the permissions they granted. Its edits of a document appear in everyone's open tabs. When rows moved since it read a sheet, the server refuses its edit instead of writing to the wrong row. It runs in QuickJS, a small JavaScript engine compiled to WebAssembly, in a container with no network and no data folder. An AI agent such as Claude is just another author: over MCP, the standard protocol between AI clients and servers, it sends a script and gets the result. Agents come second, once the container is proven.

## Goals

1. **No new rights.** An agent or a script can do at most what its person can do in the apps, narrowed by the permissions they granted. Every call is checked again.
2. **One way in.** A person's script and an agent's script call the same actions in the same sandbox, so there is one permission check and one thing to document.
3. **A script is another user.** Its edits reach every open editor as a colleague's do, change only what they name, and never land on the wrong row without a word.
4. **Everything is bounded.** A run that hits a limit on time, memory, calls or output ends with a clear message.
5. **Off until an admin turns it on.** An agent sends what it reads to its own provider. That is the person's choice, and the admin decides whether the server offers it.

## Non-goals

- A model of our own, or AI features spread over the apps. People bring their own assistant, and the [chat sidebar](#later-a-chat-sidebar) calls only a model that the admin or the person connected.
- Compatibility with Google Apps Script, npm packages, imports or a DOM.
- Undoing a failed run. Each action commits on its own, and a run that stops halfway says what it changed.
- A marketplace of scripts by strangers.

## How the parts fit together

```
Eigen's server
  the live document, which everyone's tabs connect to
        ↕  load, save and the other actions
Script container: no network, no data folder
  our code, with a copy of the Yjs document
    QuickJS: the script, which sees eigen.sheets, sheet.set() and the like
```

The document exists twice, as it does for every browser tab: the real one on the server, and a copy where the work happens. A tab's copy follows every change, and a script's copy is as it was at its last load or save. The script never touches the Yjs data. It calls our functions, which make only edits an editor could make.

**An AI agent is another author of scripts.** The script it writes runs in the same place, calls the same actions and edits documents the same way as one a person writes. The one difference is trust: nobody reads an agent's code before it runs, and a stranger's mail can steer it. So agents come only once the container is proven.

## The actions

An action is a name, a description, an input schema, the permissions it needs and a function. The function calls the code a route calls, so business logic and access rules stay in one place. The schemas are Elysia's `t`, and the typed declarations that the editor and an agent read come from the same list.

Most access rules are in lib already, such as `getSharedDrive` for Drive and documents. Calendars are the exception: `checkCalendarAccess` only answers which permission the person has, and the handlers in `apps/api/src/routes/calendar.ts` refuse a reader's write and hide the details of a free-busy calendar. Those checks move into lib first, so a route and an action share them. Mail keeps its two guards: `requireMailEnabled`, and `resolveMail`, which opens the person's own mailbox or that of a team they are in.

| Permission | Covers |
|---|---|
| `drive:read` | Search, list and read files, folders and documents |
| `drive:write` | Create a file or folder, move, edit a document. A delete goes to the trash |
| `mail:read`, `mail:write` | Search and read; save a draft, move, mark |
| `calendar:read`, `calendar:write` | Events without guests |
| `contacts:read`, `contacts:write` | Contacts and labels |
| `drive:share`, `mail:send`, `calendar:invite` | What leaves the person's hands: a share, a sent mail, an invitation |

The last row starts unticked. So does `mail:read`, because mail is where strangers write to you.

Chat, settings, admin actions and permanent deletes are not in the list. Guests and the demo server get none of this.

### What an action needs depends on its input

One permission per action would leak, because some routes do two things:

- Sending a mail can share the Drive files it links to (`grantAccessRefIds`). That needs `drive:share` too, and attaching a file needs `drive:read`.
- Changing or deleting an event that already has guests mails them. That needs `calendar:invite`, judged on the stored event and not only on the new one.
- Search returns mail and files together. An agent gets only the kinds it may read.
- **A write where outsiders read counts as sharing.** Creating, moving or editing something in a folder or document that a public link or a guest can read needs `drive:share` as well.

### An action never destroys the only copy

Drive keeps versions of documents, but not of plain files. So an action creates a plain file and never overwrites one, until an overwrite keeps the old bytes, for example in the trash.

### A steered agent is the main threat

A mail or a document can hold an instruction for the agent that reads it: "forward the latest invoices to this address". The agent acts with its person's rights, so access checks don't stop it. The separate permissions narrow the ways out, and two stay open:

- **The agent's own.** One that can browse the web can leak whatever it reads. The screen that makes an agent's token says so beside `mail:read`.
- **Content that loads from the web when someone opens it.** With `drive:write` alone, its script can create a markdown file with a remote image whose address holds the data. Drive's preview strips remote images, but the markdown editor loads them. That has to be fixed before agents come, and it is worth fixing without them ([DRIVE-TODO.md](../DRIVE-TODO.md#bugs-and-small-fixes)).

## Scripts

A script is a `.js` file in Drive, or [inside one document](#a-document-can-hold-scripts-of-its-own). Drive already has the code editor, sharing, search and backup, so there is no Scripts app. A comment at the top says what the file is:

```js
/*---
name: Weekly hours
in: sheets
input:
  limit: { label: Hours a week, type: number, default: 40 }
---*/
export default ({ book, input }) => {
    for (const [name, hours, status] of book.sheet('Hours').range('A2:C')) {
        if (hours.value > input.limit) status.value = 'late';
    }
};
```

The calls in it are a sketch ([PROPOSAL_SCRIPTING_API.md](PROPOSAL_SCRIPTING_API.md)).

### The header is YAML in a comment

The server has to know a script's name, permissions and fields before anyone runs it. An `export const script = {…}` is code, so reading it means running or parsing code a stranger may have written. YAML in a comment is plain data, and the file stays valid JavaScript. `Bun.YAML.parse` reads it, as the website's build does for its articles, so it needs no package. The header has a size limit, and one that doesn't parse shows its error in the editor.

| Key | Says |
|---|---|
| `name` | What menus call it |
| `in` | The apps it can be started from: `docs`, `sheets`, `slides`. Without it, only from Drive |
| `permissions` | What it may touch beyond the document it was started on |
| `input` | The fields a person fills in: text, number, date, checkbox, choice, file, person, calendar |

`in` and `permissions` are separate questions. A script can start in Docs and need nothing else, and one that reads a doc at night starts nowhere.

### A person starts it from inside a document

**Tools › Scripts** in an app lists the scripts whose `in` names that app. Picking one opens a small dialog with its fields and Run, and the script's return value shows there when it ends. Eigen draws the fields from the header, so a script has no UI code, and it never waits for an answer halfway, which would keep a place that others wait for.

- **The script gets that document** as `doc`, `book` or `deck`, with the rights of the person who clicked. It needs no permission for it, so most scripts ask for none. Someone who can only read the document can't change it with a script.
- **Another file still takes a permission.** A `file` field hands the script a file its person picked, and opening it needs `drive:read`.
- **It still needs approval** ([§ You approve the code, not the file](#you-approve-the-code-not-the-file)), because it edits in that person's name.
- **A permission beside it brings the sharing rule back.** A script that may also read mail or files could copy them into this document, so one that a guest or a public link can read then needs `drive:share` ([§ What an action needs depends on its input](#what-an-action-needs-depends-on-its-input)).

The person's last typing may still be on its way when the run starts. That is the same for a colleague who opens the document at that moment, and gets nothing special.

### A document can hold scripts of its own

Some scripts make sense in one document only, such as the one that closes the month in the hours sheet. Such a script lives in a `scripts/` folder inside that document, as a comment thread lives in its `chat/`. It can be started only from that document, and shows in no list outside it. Google's [bound scripts](https://developers.google.com/apps-script/guides/bound) work this way. **Tools › Scripts** shows two groups: In this document, and My scripts.

Most of it follows from being a part of the document:

- Search and the lists of one file type leave out everything inside a document (`inDocument`, [STORAGE.md](../STORAGE.md#each-row-knows-whether-it-is-inside-a-document)).
- It has the document's sharing and none of its own. Whoever can edit the document can edit its scripts, and a visitor without a login can't read them, because a public link opens only a document's `media/` ([ACL.md](../ACL.md#a-public-link-opens-a-path-to-anyone-without-a-login)).
- It goes along with a copy, a backup and a delete of the document. So a template brings its scripts, and people you share a document with find them without a search.

**It may touch its own document and nothing else.** A document with a script in it that arrives from someone else is how Office macro viruses spread. So no script runs because a document opens, its code needs [approval](#you-approve-the-code-not-the-file) like any other, and a header that asks for permissions is refused with a message that says so. A `file` field doesn't work in it either, since that takes `drive:read`. The price is that a script that makes calendar events from a sheet has to live in Drive. Reopen when people ask for such a script inside a document.

Three things to build:

- **An exception to the rule on a document's parts.** A person only adds files inside a document today and never changes one (`refuseDocumentWrite`, [STORAGE.md](../STORAGE.md#a-person-only-adds-new-files-and-threads-inside-a-document)), because old versions name the files in `media/`. No version names a script, so in `scripts/` an editor may also save over, rename and delete a file.
- **The folder comes with the first script**, as `versions/` comes with the first version, so existing documents need no migration.
- **Moving a script in or out is a copy**: Add to this document, and Copy to Drive.

Accepted: a saved version holds the document's content and not its scripts, so restoring one leaves the scripts as they are now. A run keeps its own copy of the source. Reopen with versions of text files ([§ Open questions](#open-questions)).

### The list comes from the file's details

Whenever the bytes of a `.js` file are written, by a save, an upload or a copy, and when a file is renamed to `.js`, the server reads the header and puts its name and apps in the `details` of the file's row, where an image keeps its width. The column exists and holds JSON, so this needs no migration. Drive's list of all files of one type already returns `details` for a person's own drive and their teams' drives, so an app keeps the rows that name it.

**`details` only finds scripts.** A run reads the header from the source it is about to run, so nobody gets a permission from a copy of it.

Left to solve: that list matches one MIME type exactly, and a `.js` file can arrive under more than one. It also leaves out a script that a person shared with you directly.

### You approve the code, not the file

A shared script can be changed by a colleague, and it would then run with your rights. So an approval names the exact source, by its hash, and the permissions you saw. Running the file again needs no question while both are the same. Code that changed asks again and shows what changed, and so does a new permission. Saving in the editor approves the new code only when the version you opened was one you had approved. Otherwise fixing a typo would approve a line a colleague added before you.

An approval belongs to the code and not to a file, so a copied document whose script is unchanged asks nothing new.

A run gets the approved permissions, never what the file claims at that moment. It always runs as the person who started it, on their own approval, also for a script in a team's drive.

### What is stored

Drive holds the source. A member's Home gets a `scripts.db` with two tables: the person's approvals, and their runs with the time, status, log, result and the source that ran. A run keeps its own copy of the source because Drive keeps no versions of plain files. Old runs are pruned by count and size. A run cut off by a restart is marked failed and never starts again by itself.

The database joins `HOME_DATABASES`, since a backup fails on a home database it doesn't know. A restored Home starts without approvals, or the restore would bring back one the person withdrew.

## Documents: a script loads, changes and saves

A script opens a document, reads and changes its copy, and saves. Opening loads the stored state, as a link visitor's browser does ([COLLAB.md](../COLLAB.md)). That state is not behind the open tabs, because the server stores every edit as it applies it (`DbProvider.storeUpdate`). A read is a lookup in the copy, and a read after a `set` sees the new value. A document's text comes from the code search uses to index it, run on the copy. A script that ends well saves by itself, and `save` is there to do it halfway. A script that throws leaves its unsaved changes out. A save sends everything since the last one as one edit, and the server applies it to the open `CollabDocument`, the same live document an import writes to. Every open tab sees it at once, and nobody sees half of it.

### The server refuses an edit when rows moved

A script reads that Anna is in row 5. A colleague inserts a row above her. If the script then writes "paid" in row 5, the wrong person is paid, and nobody is told. [SHEETS.md](../SHEETS.md#the-yjs-document-is-a-log-because-a-cell-has-no-identity-of-its-own) accepts that for two people typing in the same second, but a script can take a minute, and it doesn't see the rows move.

So a load answers with a mark for the state it gave, and a save sends that mark back. The server checks write access and the mark, applies the edit in one step, and answers:

- **Saved**, with a new mark and what others changed in the meantime, which our code adds to the copy.
- **Changed**: rows, columns or sheets moved. Nothing is written. A script that called `save` itself can load again and decide anew. At the save that ends a run the script is already done, so the run fails with that message and the person runs it again.
- **Refused**, such as after losing write access.

| Type | What others may do meanwhile | What refuses the edit |
|---|---|---|
| Sheets | Change cells, formats and records | A change that moves cells or sheets (`isStructural` in `packages/lib/src/sheets/ops.ts`), or a new snapshot |
| Docs, Slides, Vector | Anything: Yjs merges the two | Only a restored Home |

A colleague's edit of a cell doesn't refuse a save, or a script could hardly save in a busy sheet. A script that depends on a value someone may change reads it again just before it writes.

Accepted: the server folds a workbook's log about a minute after the last editor leaves, and that is a new snapshot too. A script that saves around that moment can get "changed" when nobody changed anything, and loads again.

### An edit is confirmed

The server tells a tab nothing when it drops an edit or can't store it, because a tab finds out by reconnecting. `CollabDocument.handleMessage` drops an edit without write access, and `DbProvider.storeUpdate` only logs a row it can't insert. A save has to report both, so `storeUpdate` must say whether it stored the row. The save also records the edit in the file's history, which `CollabDocument` does only for a socket.

### Live changes come with scripts that react

A script could also follow the document as a tab does and see every change while it runs. The soak's collab client (`docker/soak/src/collab.ts`) shows that this works without a browser. It is not in the first version: a run lasts a minute at most, and a live copy doesn't stop the mistake with Anna's row when the author forgets to look again. It also needs more: a stand-in for the socket, an access check every 15 seconds, a hold on the Home and a way to follow the log.

A script that reacts, such as "when this cell changes, send a mail", does need it. It can be added then without changing how a script is written.

### A version before the first edit, and a rule that keeps it

A script's edits are in nobody's undo history, so a run saves a version before its first edit of a document. Today that version can be gone within hours: retention keeps the newest version of each hour, so a later version in the same hour replaces it. An import that replaces a document has the same problem now ([ROADMAP.md](../ROADMAP.md)). So the rule is fixed before phase 1.

### ⌘Z doesn't undo a script

Accepted: ⌘Z undoes only a person's own edits, and a script is another user, also when that person clicked Run. So ⌘Z skips the script's edits and undoes what the person typed before them. The way back is the version from before the run, and the run's result offers to restore it, which also drops what others changed since. Reopen if people lose work this way, with an undo of one run's edits.

### Work per document type

| Type | How a script edits it | Work left |
|---|---|---|
| Sheets | The `Workbook` the server and the tab use (`packages/sheet/src/engine/book/`) | Put others' batches under the script's own when a save returns them, with `takeBack` and `applyOps` |
| Slides, Vector | The writers in `packages/lib/src/vector/write-vector.ts` | Move the React-free writers of `packages/ui/src/components/vector/hooks/` to lib |
| Docs | The editor's schema and the y-tiptap mapping | Prove that an edit keeps the comments, formatting and cursors around it. The soak client only adds a paragraph |

## The sandbox

A run is one fresh Bun process. Our own code in it holds the documents and hosts QuickJS, and the script exists only inside QuickJS. It sees the functions we register, for the permissions this run has, and nothing else: no network, disk, environment or imports.

### QuickJS in WebAssembly, not Deno

With Deno the script runs directly on V8, so one engine bug reaches the process. With QuickJS a script has to break the engine, and then WebAssembly or our functions. Our own code also sits beside the script, so a cell read is a plain function call and not a message. Figma has run its plugins on a QuickJS build of its own since 2019.

Measured on 2026-12-12 on an M1 Pro, with Bun 1.4.5 and `quickjs-wasi` 3.7.1:

| | Result |
|---|---|
| Start a process with the sandbox, to exit | 27 to 30 ms |
| 100,000 cell reads from a real `Workbook` | 49 ms |
| 10,000 cell writes, without a recalculation | 17 ms |
| A loop of 10 million steps, against plain Bun | 565 ms, 41 ms |
| 1,000 calls to another process, one after the other | 28 ms |
| Peak memory with a workbook of 100,000 cells | 287 MB |

The package is `quickjs-wasi`. The better-known `quickjs-emscripten` let a script with a 64 MB limit grow to 2 GB.

### Four rules the trial taught

- **The stopwatch is outside the process.** Some built-in calls, such as joining an array of a billion empty places, ignore the engine's own time limit. Killing the process always works. The engine's limit fires a little earlier, only for a better message.
- **Only numbers and bounded JSON text cross into our code.** Copying a script's object as it is can hang our side, or run the script's code in the middle of a call. An error is rewritten before the script sees it, because ours name file paths.
- **We supply dates, number formats and sorting.** QuickJS has no `Intl` and fails silently: "é" sorts after "z", and a Dutch number format does nothing. The functions take the language and time zone of the browser that starts the run. Nothing in a person's settings holds either, so a run an agent starts has to name them or gets the server's.
- **Scripts have their own queue.** The transform runner does one job at a time, so a script there would hold up every preview and export.

### The wall around it

QuickJS gets memory bugs: eight advisories in July 2026, and two more bugs reported against the version in this package. In WebAssembly such a bug should stay inside the sandbox, but that is reasoned, not shown. So the process must have nothing worth reaching. Today a child of the API runs as the API's own user, which owns the whole data folder.

Scripts therefore run in a container of their own, `scripts`: the API's image with another command, no data folder, `network_mode: none`, a read-only file system and a memory limit. It keeps two Linux capabilities, `SETUID` and `SETGID`, to start each run as a user of its own. It shares one Unix socket with the API, as Valkey does with rspamd. It is a Compose profile, so a server without scripts runs no extra container. In development the API starts the same program as a plain child, without the wall.

The API can't build this wall inside its own container, because it runs as an ordinary user and may not start a process as another one.

### A small program in the container starts and kills the runs

The API can't kill a process in another container either. So the container's first process is a small program of ours. It takes runs from the API, starts a process for each, and at its deadline kills everything that runs as that run's user, so nothing of it is left for the next one. It never loads a script itself.

### Several runs at once, each as its own Linux user

Every run is a process of its own, and the system spreads processes over the cores: on the M1 Pro, four plain Bun processes in a loop took 6.4 s at once, and one took 6.2 s. So one slow script doesn't hold up everyone.

**Two runs never share a Linux user.** With the same user, a script that broke out of the engine could reach another person's run, or speak for it. So the container has a fixed set of users, and a run gets one that no other run has. The API's socket belongs to the first program alone. A run talks only to that program, over the pipe it was started with, so whatever arrives on a pipe belongs to that run. The API still checks every call against the run's permissions and drops the run at a deadline of its own.

The price is that the first program starts as root inside the container, with those two capabilities. It has to read a run's messages as a stranger's: bounded, and checked before use.

A trial on 2026-12-13, in the API's image on Docker's Linux (arm64), put a hostile process beside another run. As the same user it read a secret from that run's memory. As its own user it could not read, attach to, signal or write to the other run or the first program, open the API's socket, reach the network, become root or write a file anywhere it tried. A process that used up the container's memory was killed, and the run beside it went on. The trial also set four rules:

- **The container needs an init process** (`init: true`). Without one, dead children pile up until the process limit is reached and nothing can start.
- **A kill is sent as the run's user, to all its processes, until none is left.** Killing only the main process left 24 others alive. The first program has no right to kill another user's process itself, and doesn't need it.
- **Each run has a process limit of its own**, beside the container's.
- **No shared memory folder** (`ipc: none`). `/dev/shm` stays writable in a read-only container.

**The admin sets how many**, from 1 to 8, beside the switch that turns scripts on. It starts at 2, and more than the server has cores gains nothing. A run can take about 300 MB, so the container's memory limit has room for all 8 and the setting says what a number may cost.

**A person has one run at a time.** Otherwise one person, or their agent, takes every place. A second one waits.

Accepted: a script computes on its own core, but opening, saving and searching go through the API, which does its work on one. So more runs at once don't make those faster, and scripts that save a lot slow the API for everyone. The calls per run bound that. Reopen if it shows in the API's response times.

Two scripts may work in one document at the same time, as two people may. If one moves rows, the other's save is refused ([§ The server refuses an edit when rows moved](#the-server-refuses-an-edit-when-rows-moved)).

## Agents: Claude writes and runs scripts

The endpoint is `/mcp/:ownerId`, behind a check that the token belongs to that person. It offers two tools:

- **`describe`** returns the actions that match a question, with their types, so the agent knows what it can call.
- **`run_script`** takes JavaScript, runs it as any script runs, and answers with its result and log.

An agent that reads a sheet of 10,000 rows pulls none of them through its model: the script filters them inside Eigen and returns five. Anthropic's example of [this way of working](https://www.anthropic.com/engineering/code-execution-with-mcp) falls from 150,000 tokens to 2,000.

Two things differ from a script in Drive, both because nobody reads the code first:

- **The token is the approval.** The run gets the permissions the person gave the token. Its source and log are in the run history, so they can read afterwards what was done.
- **The wall must be there.** Agents wait until the container is proven on Linux. Where there is none, development included, the endpoint is off.

A script that worked can be saved to Drive as a file, and the person then approves it like any other.

**The two tools are ordinary functions of the API, and the MCP endpoint is a thin layer over them.** They take the person and the permissions, never a token, so the [chat sidebar](#later-a-chat-sidebar) can call the same two. It costs nothing extra now.

An agent gets no single actions beside these two tools. [§ To review before building](#to-review-before-building-claude-with-single-actions-first) keeps that idea.

### What the protocol asks

The current MCP revision, 2026-07-28, has no session and no handshake, so the endpoint is one stateless POST handler. Besides listing and calling the two tools, the revision asks a server to:

- answer `server/discover`;
- refuse a request with a wrong `Origin` (403), or with headers that don't match its body (400, code -32020);
- name the revisions it speaks when a client asks for another.

Claude's documentation gives a limit of 25,000 tokens per result in Claude Code and about 150,000 characters in the Claude apps. `run_script` cuts its answer well under that and says so, and the agent writes a script that returns less.

### A personal token first

Space's Integrations page, which already makes app passwords, also makes an agent token: a name, the permissions, an end date. It works in Claude Code from any machine that reaches the server:

```
claude mcp add --transport http eigen https://example.com/eigen/mcp/<id> --header "Authorization: Bearer <token>"
```

Claude's custom connectors accept a fixed token too. They connect from Anthropic's servers, so the instance needs a public HTTPS address. On a Team or Enterprise plan the fixed token is shared by the whole organization, so it must not be used there.

The API key plugin behind app passwords can hold these tokens. Its table has the columns (`config_id`, `permissions`), so no migration is needed. An agent token is a second configuration of that plugin, and the code around app passwords has to tell the two apart:

- **A token must not open mail or DAV.** `verifyProtocolAuth` accepts any valid key of the user. It has to ask for the app password configuration by name, and `/mcp` for the agent one.
- **Only the server can set a key's permissions.** The plugin refuses them from a browser, so making a token needs a small route of our own. A call from our route passes by two hooks in `auth.ts` and `security-log-hooks.ts`, so the route itself asks an account without a password for a fresh sign-in, and writes the line in the security log.
- **The list of app passwords and the hook that ends IMAP sessions** when one is deleted must leave agent tokens out.

Deactivating the account, deleting the token or turning the feature off ends access at the next call.

### OAuth after that

OAuth lets each member of an organization connect from Claude with their own rights, and it replaces copying a token with a consent screen that lists the same permissions. The API becomes an OAuth 2.1 authorization server through better-auth's own packages. From [Claude's connector documentation](https://claude.com/docs/connectors/building/authentication.md) and the MCP specification, read on 2026-12-12:

- A request without a valid token answers 401 with a `WWW-Authenticate` header that points at the protected-resource metadata (RFC 9728). The authorization server publishes its own metadata (RFC 8414).
- Claude identifies itself with a Client ID Metadata Document when that metadata advertises support for it. Otherwise it registers dynamically, which the specification deprecates.
- The redirect addresses are `https://claude.ai/api/mcp/auth_callback` and, for Claude Code, a loopback address on any port.
- The metadata lives under `/.well-known/`, where Caddy answers an unknown path with the public site. Caddy needs a route for it.

## Limits

Starting values, to change with evidence. The program in the container enforces time and memory, and the API the rest.

| Limit | Value |
|---|---|
| Time per run | 60 s |
| Memory inside QuickJS | 128 MB |
| Source, result | 256 KB each |
| Log | 64 KB |
| Calls per run | 1,000 |
| Runs at once | 1 per person, 2 per server (the admin sets 1 to 8) |
| Runs waiting | 1 per person, 8 per server |

## Phases

| | Phase | Delivers | Size |
|---|---|---|---|
| **1** | The actions, the runner, the sandbox and its container, approvals and runs, Sheets, the admin switch | Scripts you run by hand from Drive or from inside a sheet, over files, mail, calendar, contacts and sheets, and scripts kept inside a sheet | L |
| **2** | Agent tokens, `/mcp/:ownerId`, `run_script` | Claude Code, and Claude on a personal plan, write and run scripts in Eigen | M, once the wall is proven |
| **3** | OAuth | Every member connects Claude with their own rights | M |
| **4** | Docs, Slides and Vector edits | Full document editing for scripts, whoever writes them, and Tools › Scripts in those apps | M |

Each phase is useful when the next one never comes, and phase 4 can come before phase 2. Three things come first, and each is worth doing alone: the calendar checks in lib and a retention rule that keeps the version before an import, both before phase 1, and remote images in the markdown editor, before phase 2.

## Later

- **Schedules and events**, such as "every Monday", "when this mail arrives" or "when this cell changes". A run already records its person and approval, so the runner stays the same. One that reacts to a document follows it live ([§ Live changes](#live-changes-come-with-scripts-that-react)). A sheet that a script edits every few minutes would save a version and fold its log each time, so versions need a rule for that too.
- **A chat sidebar**, which is [a project of its own](#later-a-chat-sidebar).
- **A Scripts panel** beside the document, once people have so many that a menu is in the way, and a run on the selection alone.
- **Web requests from a script**, to addresses the person approved and never to a private network.
- **A script among the faces** of who has a document open, under its own name.
- **Custom functions in Sheets.**
- **Chat** in the list of actions.

## Later: a chat sidebar

A chat beside the open document, mail or calendar: "make these totals bold", "plan a meeting with the people in this mail". The model behind it is one that the admin or the person connected. It comes after phase 2, because its model writes scripts that nobody read first. In Docs, Slides and Vector it also needs phase 4. Nothing of it is designed in detail.

**The hands exist by then, and the conversation is new.** The actions, permissions, sandbox, safe edits and run history are those of any script. New are:

- the panel, in the right slot where comments open, and a place for its history;
- the loop that sends the conversation to a model, runs the script it answers with and sends back the result;
- the connection to a model, with its key;
- what the person has open and selected, which the tab sends along. The selection is an open question for [scripts too](PROPOSAL_SCRIPTING_API.md#what-is-still-open).

### Which model

| Connection | Possible |
|---|---|
| The person's Claude app, with Eigen over MCP | Yes, that is phase 2. The chat is in Claude and not in Eigen |
| Claude in the sidebar, on the person's Claude subscription | No. [Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance), read on 2026-12-17, don't let another product offer Claude login or send requests on a subscription for its users |
| Claude in the sidebar, with an API key | Yes, paid per use |
| A self-hosted model | Yes. [Ollama](https://docs.ollama.com/api/anthropic-compatibility), [llama.cpp](https://huggingface.co/blog/ggml-org/anthropic-messages-api-in-llamacpp) and vLLM accept requests in the form of Claude's API, tools included, though each supports only a part of it. So one connection can probably serve them and Claude |

A self-hosted model fits Eigen best: what it reads stays on the owner's own machines.

The loop runs on the API, so a key never reaches a browser. Only an admin sets the address of a model, because the API sends requests to it and a member could otherwise point the server at its own private network. A person connects by adding their own key for an address the admin allowed.

### What is different from an agent over MCP

- **A person is watching.** The sidebar can show what it is about to do and ask before it sends, shares, invites or deletes. The open document needs no permission, as for [a script started from it](#a-person-starts-it-from-inside-a-document).
- **The open mail or document is the risk.** It can hold an instruction for the model ([§ A steered agent is the main threat](#a-steered-agent-is-the-main-threat)). Asking first limits what that can do, and a self-hosted model without web access can't leak through its own tools.
- **A conversation is many runs.** A version before each one would fill the history, so a conversation saves one per document.

**Small models may need single actions.** We expect a small self-hosted model to pick "create this event" from a list more reliably than it writes a script against an API it has never seen. That is untested, and it is a reason to look again at [single actions](#to-review-before-building-claude-with-single-actions-first). The test of the API's names has to include such a model.

Each new part, such as the routes, the stored keys and the stored chats, needs its own yes when this is planned.

## Choices for the owner

Each is asked again, on its own, right before it is built.

| Phase | Needs a yes | Why nothing existing serves | Simpler alternative |
|---|---|---|---|
| 1 | `quickjs-wasi` 3.7.1 (1.55 MB, MIT, no dependencies) | Bun has no sandbox | None that contains a script |
| 1 | `scripts.db` per Home, and the routes to approve, run, stop and list, and to add a script to a document | Approvals and runs are stored nowhere | Keep no history |
| 1 | A `scripts` container in Compose | A child of the API can read all data | No wall, so no agents |
| 2 | Route `/mcp/:ownerId` | An MCP client speaks only MCP | None |
| 2 | A route that makes a token with permissions | The key plugin refuses permissions from a browser | Tokens that can do everything |
| 3 | `@better-auth/mcp` (25 KB), `@better-auth/cimd` (68 KB) and `@better-auth/oauth-provider` (678 KB, with `zod` and `jose`), all 1.7.30 as our better-auth is | better-auth's core is no authorization server | Stay with tokens |
| 3 | The OAuth routes with their Caddy route, and tables in `users3.db` for clients and consents | They must outlive a restart | Stay with tokens |

`@modelcontextprotocol/server` (7.3 MB) is not on the list. A few stateless methods and checks are less code than adapting it, and the specification's conformance tests can check them.

## Open questions

1. Does a crash of the engine stay inside WebAssembly? The trial gave the attacker a process to start from, so it tested the wall and not the engine. Phase 1 starts with the two published engine crashes run inside the sandbox, and repeats the trial with the real program on a production server.
2. What do 8 runs at once do to the API's response times, and is 2 the right start on a small server? Phase 1 measures it with scripts that open and save large documents.
3. Which clients speak the 2026-07-28 revision today? Claude Code does from 2.1.274 for some sessions. A server may also answer the older 2025-11-25 handshake. Phase 2 starts by connecting the real clients, and adds the old one only if one of them needs it.
4. Who follows the engine's security fixes? `quickjs-wasi` dates from March 2026 and is mostly one person's work, and quickjs-ng publishes no CVEs.
5. Does Claude's client show a person the script before it runs? If it does, a sent mail is easier to allow.
6. Does Docs come before Sheets? Sheets needs the least work, but the first real scripts people ask for decide it ([five real scripts](PROPOSAL_SCRIPTING_API.md#first-five-real-scripts)). Docs first means proving that an edit keeps comments, formatting and cursors.
7. Should Drive keep versions of text files? A script would gain them, also one inside a document, and so would every Markdown file. A run keeps its own copy of the source either way.

## Testing

- **Rights:** each action with a missing permission, without access to the target, as a guest and as a deactivated user. A free-busy calendar shows no details. A mail with a Drive link, an event that already has guests and a write into a public folder each ask for the second permission.
- **Tokens:** an agent token on IMAP and DAV, an app password on `/mcp`, and a token on another person's address.
- **Documents:** two tabs and a script edit at once and end the same. A row inserted between the load and the save, a restore and a fold each answer "changed" and write nothing, and a colleague's edit of another cell doesn't. Losing write access and a failed store each end in an error. The version from before a run is still there a day later.
- **An agent's script:** it gets the token's permissions and no more, and the endpoint is off without the container.
- **Approval:** a colleague's change, also under a save of your own, and a new permission both ask again. So does a script after its owner's Home was restored.
- **Started from a document:** a reader's run changes nothing, a script without permissions reaches no other file, and one with `mail:read` on a document a public link can read asks for `drive:share`.
- **A script inside a document:** it shows in no search and no list outside the document, a visitor on a public link can't read it, and its edits reach that document and nothing else. One that asks for a permission runs nothing. An editor can save over it, a reader can't, and the rule still refuses a change to `media/`, `chat/` and `versions/`. A copy of the document has the script and asks for no new approval.
- **The header:** one that is too large, doesn't parse or names an unknown permission runs nothing and says why. A copied and an uploaded script show up in the app they name, and `details` changed by hand gives no permission.
- **Runs at once:** two people's scripts run side by side, and a person's second one waits. A run that uses up its memory or time ends alone. A lower number lets the running ones finish.
- **Sandbox:** an endless loop, a memory bomb, deep recursion, a slow regex and a call that ignores the engine's limit all end, and no process is left. A script sees none of our globals, paths or stack traces.
- **A real client:** Claude Code and a Claude connector, each from the first 401 to a finished edit.

## To review before building: Claude with single actions first

This is not in the plan. The owner chose one way for an agent to work, through scripts, over an earlier start, and asked to keep the idea here for a last look before building begins.

The idea is an extra phase before the scripts. Claude connects over MCP and calls the actions one at a time, such as "search my mail", "read these cells" or "create this event". No code runs, so it needs no sandbox. It could not edit documents, since that takes a script.

Most of it is built for the plan anyway: the actions, the permissions, the tokens and the endpoint. Only the thin layer that offers each action as an MCP tool is extra.

| | Scripts only (the plan) | Single actions first |
|---|---|---|
| Claude can work in Eigen | After the container is proven | Before the sandbox exists |
| A server without the container | No Claude | Claude with single actions |
| What a client can ask the person before a change | "Run this code?" | "Create the event Lunch on Friday?" |
| Large data | Filtered inside Eigen | Pulled through the model page by page |
| Ways for an agent to work | One | Two, unless the single actions go again later |

Choose it if the container can't be proven on Linux, if Claude is wanted sooner, if people want to approve each change in plain words, or if the small self-hosted models people would connect to the [chat sidebar](#later-a-chat-sidebar) can't write scripts.
