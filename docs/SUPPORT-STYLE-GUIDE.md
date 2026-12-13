# Eigen Support Writing Style Guide

> **TLDR:** How to write the help-center articles in `apps/index/src/data/support/`: short, plain and true, as if you explain Eigen to a colleague. Read this before you write or review an article.

The help center should read as if one calm, friendly person wrote it: someone who knows Eigen well and shows a colleague how to use it.

## The short version

1. **Explain it the way you would to a colleague.** Say what the reader can do and the few things worth knowing, not every feature, option or edge case.
2. **Each section opens with what you can do.** Then the steps, then stop.
3. **Details are links, not paragraphs.** A detail only some readers need belongs in the article that covers it, and you link there.
4. **Say what is there, never what isn't.** No lists of what doesn't work, not even "yet". The one exception is a warning that keeps a reader from losing data or locking someone out.
5. **Correct, or cut it.** Check every claim against the code, or click it through in the running app. If you can't confirm it, delete it. Incomplete is fine; incorrect is not.

The About pages work this way ([HELP-CENTER.md § The About pages](HELP-CENTER.md#the-about-pages)). So do these three articles. Read them before you write, and match them:

- `apps/index/src/data/support/mail/get-started.md`, an overview.
- `apps/index/src/data/support/drive/share-a-file.md`, a short how-to.
- `apps/index/src/data/support/connect/mount-drive-on-your-computer.md`, a longer how-to.

To find the code behind a feature, start at [README.md](README.md) and [ARCHITECTURE.md](ARCHITECTURE.md).

## Who you write for

The reader uses a computer every day but knows no jargon. Describe what they see and click, never how it's built. The Self-hosting section is the one exception: its reader runs the server and knows Docker, files and commands.

- **No implementation words**, such as `Yjs`, `ACL`, `ApiError`, `Eden`, `Elysia`, `SQLite`, `WebSocket`, `SSE`, `Drizzle`, `Home`, `container` or `data.db`. WebDAV, IMAP and CalDAV are fine, since people set them up in other apps. So is "mount" in an admin article, since Admin uses that word; in an app article, say "drive".
- **Name the effect, not the mechanism.** "Eigen refuses the message", not how the server checks it. An error code the reader sees on screen stays, in `code` font, so they can match it.
- **No history.** Describe Eigen as it is now. What it did before, or why it was built this way, belongs in the domain doc.
- **Name what changes, not what works as expected.** Fonts becoming Eigen's own is worth a line; bold text staying bold is not.
- **No thresholds, counts or rare cases**, unless the reader meets them on screen. A fix to a rare case changes no article.

## Voice

Warm, plain, concrete and honest, like the writing on [reindernijhoff.net](https://reindernijhoff.net), but in the second person, because the reader is trying to get something done.

- **"You", present tense, active voice.** Steps are commands: "Click **Save**."
- **Short sentences**, one idea each, in paragraphs of two to four sentences.
- **Plain words**: "use", "turn off", "open", not "utilize", "disable", "navigate to".
- **Warm, not chatty.** No jokes, emoji or exclamation marks.
- **One line of why**, when it helps: "You can revoke an app password without changing your main one."
- **Start with the goal.** The first sentence says what the reader will get done. No "Welcome to…".
- **Cut filler words**: simply, just, easily, quickly, of course, obviously, seamless, powerful, robust, leverage, utilize.
- **No em dashes (—).** Split the sentence in two, or use a comma, a colon or brackets. Hyphens in words like "two-factor" are fine.

| Don't | Do |
|---|---|
| "Simply navigate to the Integrations page and you can easily generate a powerful app password." | "Open the **Integrations** page and click **Generate**." |
| "The file's ACL is updated when you share it." | "The people you add can open the file straight away." |
| "Users are able to restore deleted items." | "You can restore anything you've deleted." |

## Kinds of article

Every article does one job, and its `type` in the frontmatter says which:

| `type` | Job | Shape |
|---|---|---|
| `overview` | Show a newcomer around an app | What it's for, the main things you can do, links to the how-tos. Every "Get started" is one. |
| `how-to` | Get one task done | A short intro, then numbered steps to the finished result. |
| `troubleshooting` | Fix a problem | The symptom in bold, then the cause and the fix. |
| `faq` | Answer short questions | Each question a `##` heading, with a short answer. |
| `reference` | Look something up | Tables and lists, short and complete. |

Every article:

- Starts with one or two sentences on what the reader will get done.
- Uses its `title` as the page heading, so don't repeat it as a `#` heading.
- Uses `##` and `###` headings in sentence case: "Connect on macOS", not "Connect On macOS". With two or more headings, the page gets an on-this-page menu.

## Formatting

- **UI labels in bold, exactly as the app writes them**: **Move to trash**, not "Move to Trash". Menu paths use an arrow: **File → Download**.
- **Numbered lists** for steps, **bullets** where order doesn't matter.
- **`code` font** for what the reader types and for literal values, such as addresses and file names. Commands go in a fenced block.
- **Links on the words that say where they go**, never "click here". A page in the app links by its route, such as `[Integrations](/space/services)`.
- **A callout** for an important note or warning, at most one or two per article. Leave blank lines inside it:

  ```html
  <div class="eigen-callout">

  With **Anyone signed in with the link**, the other person still signs in to Eigen.

  </div>
  ```

## Pictures and films

Every picture needs alt text and every film a caption, because a screen reader reads them in place of the media. A missing caption, a missing file or a misspelled block fails the build.

- **Screenshots** go in `apps/index/public/data/support/media/<section>/<slug>/` and show in a grid of one to three columns. The alt text is the caption under each one, and a click opens it full size:

  ```markdown
  ::: grid columns="2"
  ![The Share dialog](/data/support/media/drive/share-a-file/share-dialog.webp)
  ![General access](/data/support/media/drive/share-a-file/general-access.webp)
  :::
  ```

  A quoted path after the src, as in `![The Share dialog](/…/share-dialog.webp "/…/share-dialog-small.webp")`, is a smaller file the grid shows instead.
- **A film or still the About pages already show**, under `/data/about/media/`, is used by that path, not copied.
- **`::: video`** shows a short muted loop at full width. Its `src` names the files without their endings, so `clip.av1.mp4`, `clip.h264.mp4` and the poster `clip.webp` must all be under `apps/index/public/`:

  ```markdown
  ::: video src="/data/about/media/sheets-chart" caption="A cost changes, and its bar grows."
  :::
  ```
- **`::: carousel`** shows a few stills of one subject, one at a time, each image's alt text its caption. An image src without a file ending is a looping video slide. `::: carousel autoplay` steps on by itself: keep it for a showcase like the About overview, not a how-to.

## Spelling and numbers

- **American English**: "color", "organize", "canceled". Names and protocols stay as they are: WebDAV, Google Workspace, `401 Unauthorized`.
- **But** dates are day-month-year ("5 January 2026"), units are metric and money is in euros.
- **Capitalize Eigen and its apps**: Drive, Mail, Docs, Sheets, Slides, Calendar, Contacts, Chat, Stickies, Space. Write "in Drive", not "your Eigen Drive". "Your files" and "a folder" stay lowercase.
- **Oxford comma.**
- **One to nine in words**, 10 and up in digits. Values and sizes in the app are always digits.

## Frontmatter

Every article starts with this block. The build checks it and fails on a wrong field:

```yaml
---
title: "Share a file or folder"        # The page heading. Sentence case.
description: "Give other people access to a file or folder in Drive…"  # One plain sentence: what the article gives the reader.
type: how-to                            # overview | how-to | troubleshooting | faq | reference
category: Sharing                       # Optional. A short group label.
tags: [drive, sharing, permissions]     # Lowercase. Used to find related articles.
related: [drive/get-started]            # Optional. Related articles as <section>/<file>; leave it off to match by tags.
crossSections: [getting-started]        # Optional. More sections that list this article.
order: 20                               # Lower comes first in the section. "Get started" is about 10.
updated: 2026-08-04                     # Today's date, YYYY-MM-DD, when you change the article.
---
```

- Each app's "Get started" sets `crossSections: [getting-started]`. A guide for another app, such as a mail app, lives under `connect` and is cross-listed into its app (`[mail]`, `[calendar]`, `[drive]`).
- `draft: true` keeps an article out of the build.
- **The file name is the URL**: `/support/<section>/<file>`. Never rename a published file, because that breaks links to it.

## Check before you hand it back

- [ ] It explains **the few things worth knowing**, not every feature, option or edge case.
- [ ] It says what is there, and lists nothing that doesn't work.
- [ ] **Every claim** is checked against the code or the running app.
- [ ] It does one job, matching its `type`.
- [ ] "You", present tense, short sentences.
- [ ] No implementation words, no filler words, no em dashes.
- [ ] UI labels are bold and exact.
- [ ] Links say where they go, and routes are right.
- [ ] American English, dates day-month-year.
- [ ] The frontmatter is complete, with today's `updated` date.
- [ ] It reads like the three example articles.
