# Proposal: thoughts about the scripting API

This is a supplement to [PROPOSAL_SCRIPTING_PLATFORM.md](PROPOSAL_SCRIPTING_PLATFORM.md), which says where a script runs and what it may do. This one is about what a script looks like: the names, the shapes and the rules a person or an AI model has to know to write one.

**Status:** a sketch, with nothing built. [The test of the names](#models-guess-the-outside-and-not-the-inside) settles them.

> **TLDR:** Everything a script works on is an item or an open document. Items are files, mails, events and contacts: you find them, read their properties and update them. Docs, sheets and decks are opened and then changed directly, like plain JavaScript. Every app has the same few verbs, where something lives is always an option, and only properties that always exist are properties. The names are settled by a test: give a model the type file and a list of tasks, and look at what it gets wrong.

## What it looks like

```js
/*---
name: Flag long weeks
in: sheets
---*/
export default ({ book }) => {
    for (const [name, hours, status] of book.sheet('Hours').range('A2:C')) {
        if (hours.value > 40) status.value = 'late';
    }
};
```

```js
// Items
const mails = await eigen.mail.find({ from: 'anna@example.com', unread: true });
for (const mail of mails) await mail.update({ unread: false });

const draft = await eigen.mail.create({ to, subject, body });
await draft.send(); // waits for the person's approval when the script has ended

// A doc
const files = await eigen.drive.find({ name: 'Team meeting', type: 'doc' });
const doc = await eigen.docs.open(files[0]);
doc.section('Decisions').append('- Ship in January');
for (const hit of doc.find('ACME')) {
    hit.text = 'Acme BV';
    hit.format({ bold: true });
}

// A deck
const deck = await eigen.slides.create({ name: 'Q4' });
deck.append({ title: 'Results', body: '- Sales up' });

// More than one calendar
const calendars = await eigen.calendar.calendars();
const work = calendars.find((calendar) => calendar.name === 'Work');
await eigen.calendar.create({ title: 'Review', start, end, guests, calendar: work });
```

## The words

| Where | Words |
|---|---|
| `eigen.<app>` | `find`, `create`, and `open` for an app with documents |
| An item | its properties, `update`, `remove` |
| An open document | `find`, `append`, `save` |
| A piece of a document | `text` or `value`, `format`, `remove` |

An app adds a word of its own where it needs one, such as `send` on a draft, `section` in a doc, and `sheet` and `range` in a workbook. The lists of places are `eigen.calendar.calendars()`, `eigen.mail.accounts()` and `eigen.drive.drives()`. The name is double because a plain `list()` wouldn't say whether it lists calendars or events.

## The rules

**Drive finds files, apps open them.** A name is unique only within its folder, so `open` takes a file or a link, which each point at one document, and never a name. `find` always returns a list, also for one result, so choosing the first is something the script does in plain sight. When a person starts the script, an input field of type `file` is better: they pick, and the script gets the file.

**Where something lives is an option.** A person can have more than one calendar and drive, and more than one mailbox, since [a team can have its own](../MAIL.md#a-team-mailbox-is-one-mailbox-its-members-share). So `calendar`, `account`, `drive` and `folder` are options of `find` and `create`. Without one, `find` looks everywhere the person has access and `create` uses their default.

**Only a property that always exists is a property.** So there is no `row.Hours`, taken from the text in the first row: a sheet is a grid and nothing in it marks a header row. A range gives its rows, a row is an array of cells, and the script names the columns itself. `range.values` is the same block as a plain array of arrays, for large data.

Accepted: a column inserted before C makes a script that says `A2:C` read the wrong one. The script shows which columns it uses, so the mistake is easy to find. Reopen if it bites, with a lookup of a column by its header that says what it does.

**`await` marks a call that leaves the script.** `find`, `create`, `open`, `update`, `send` and `save` need it. Reading and changing an open document doesn't, because the script works on its own copy and that copy only changes at a `save` ([how a save works](PROPOSAL_SCRIPTING_PLATFORM.md#documents-a-script-loads-changes-and-saves)).

**A document saves when the script ends well.** `save()` is for saving halfway. A script that throws leaves its unsaved changes out, so half a job never lands in a document.

**What leaves the person's hands happens last.** `send`, a share and an invitation are held until the script has ended and its person approved the list ([what waits](PROPOSAL_SCRIPTING_PLATFORM.md#what-leaves-the-persons-hands-waits-for-approval)). They return nothing, and the document's edits wait with them, so a script may write "mailed" in a cell right after `send`. After the first of them `save()` is an error.

**One word per meaning.** Times are `after` and `before` everywhere, since `from` is already the sender of a mail. Formatted text goes in as Markdown. `format` takes the same keys in every app. `remove` on a file means the trash.

**A mistake is an error that helps.** "No sheet 'Hours'. This workbook has: Uren, Totals." An unknown option and a property that doesn't exist fail the same way, where plain JavaScript would stay silent. A model corrects itself from such a message, and so does a person.

**The script gets what it was started on.** Started from a document, the function receives `doc`, `book` or `deck`, and `input` with what the person filled in. A script [kept inside a document](PROPOSAL_SCRIPTING_PLATFORM.md#a-document-can-hold-scripts-of-its-own) always gets that document, so its header names no `in` and no `permissions`, and it has no `eigen` to reach anything else. There is no `eigen.docs.current()`, because it would mean nothing to an agent or on a schedule. Models do guess it, so calling it answers with an error that names the parameter.

## What others taught us

- **Google Apps Script** has one language and one global per app, which is right. But its users must [batch reads and writes by hand](https://developers.google.com/apps-script/guides/support/best-practices), and the Docs API asks you to [edit backwards](https://developers.google.com/workspace/docs/api/how-tos/best-practices), because an insert moves every position after it.
- **Microsoft** did it twice. Excel add-ins work with `load` and `sync`, and Office Scripts is a [synchronous subset](https://learn.microsoft.com/en-us/office/dev/scripts/resources/add-ins-differences) of the same API whose [`main`](https://learn.microsoft.com/en-us/office/dev/scripts/develop/scripting-fundamentals) receives the workbook.
- **Figma** had to [make synchronous calls asynchronous](https://developers.figma.com/docs/plugins/migrating-to-dynamic-loading) when files began to load page by page. So everything that may ever leave the script has an `await` from the first day.
- **Airtable** lets a script [declare its settings](https://airtable.com/developers/scripting/api/config.md), and the app draws the form.
- **Python** keeps a script's metadata [in a comment](https://peps.python.org/pep-0723/), so a tool reads it without running the script.

## Models guess the outside and not the inside

In a small test, two Claude models, Sonnet and Haiku, each wrote eight scripts against an `eigen` global with no documentation at all. Both wrote `eigen.mail.search({ from, unread })`, `createDraft({ to, subject, body })`, `createEvent({ title, start, guests })` and `addSlide({ title, body })`. They agreed on little inside a document: how to reach a row or a cell, how to append text, and whether to save. Both also used a `current()` for the open document.

That is little evidence, from two models of one family, and the prompt named the apps. It suggests where the work is: the calls on items can follow what models expect, and Docs and Sheets need the design time and the documentation.

**The test that settles the names.** Write the API as one type file. Give it to models of more than one maker, a small one that people host themselves included, with about 20 tasks that real people have, run the scripts against a fake, and change each name they get wrong. The type file is also what `describe` answers an agent and what the editor completes from, so it is work we need anyway.

## What is still open

1. **`find` or `search`?** Both models guessed `search` for mail. `find` is shorter and the same everywhere, but `calendars.find(…)` on an array is JavaScript's own and returns one thing, where ours returns a list.
2. **Assign or call inside a document?** `hit.text = 'Acme BV'` reads like JavaScript. `hit.replace('Acme BV')` shows better that something changes.
3. **`create` on mail, or `draft`?** Creating never sends, and the name doesn't say so.
4. **How much may `find` return?** It needs a maximum, and a list that was cut has to say so.
5. **What Markdown can't say**, such as a text box, a chart or a merged table cell. Each needs a call of its own, or stays out of reach.
6. **What the selection is** when a person starts a script on one: a range in a sheet, a piece of a doc, some shapes on a slide. The [chat sidebar](PROPOSAL_SCRIPTING_PLATFORM.md#the-chat-sidebar) needs the same answer.
7. **A refused save at the end fails the run**, also when the script would have been fine on the new rows. Running it again by itself is safe only when it did nothing outside its document but hold actions.
8. **A name is forever once people have scripts.** Does the header name an API version, or do we only ever add?

## First, five real scripts

Every example so far is made up, and "Replace ACME" is Find and replace, which Docs has. Before the names are settled we need about five chores that people in a real organization do by hand today. They decide which app comes first, and they are the first tasks of the test.
