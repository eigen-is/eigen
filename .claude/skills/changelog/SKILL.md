---
name: changelog
description: Use when adding to, rewriting, polishing or reviewing Eigen's `CHANGELOG.md`, including the entries for a release, a merge that changes what a user or self-hoster sees, a request to make the changelog read human-written or friendlier, or a check that its claims are still true.
---

# Changelog

`CHANGELOG.md` is read by people who use eigen.is or self-host Eigen, and by `./eigen update`. Write every line for someone who has never seen the code. The `[0.4.0]` section is the model: match its shape and voice, a little tighter.

## What goes in

**A release's section is about as long as those before it, however much work went in.** The owner asks for this every release. There is no hard limit: compare the bullets and words of `[Unreleased]` with the last five releases before you hand anything back, and condense until it is in line with them.

- **One bullet per topic, not per change.** Everything about drafts, or about repeating events, is one bullet that names the two or three effects most people notice. A new line first looks for the bullet it can join.
- **A small fix gets no bullet**: a rare case, a detail of one dialog, a nudge in the look, a label. Leave it out; the commit has it. An audit that finds a missing change adds it only when it beats a bullet already there.
- **What always stays**: a new feature, data someone could lose, what an updater has to do, and a security fix, merged with its neighbors.

Changes count since the last release tag (`git describe --tags --abbrev=0`), not since the last commit. Never in:

- a regression introduced and fixed between two tags
- refactors, renames, lint rules, cast counts, tests, check timings and review fixes
- what only a developer's Mac shows, since Eigen runs on Linux in Docker ([SELF-HOSTING.md](../../../docs/SELF-HOSTING.md))

A self-hoster's change goes in when they can see it on their server, in plain words and with the number they can check, as 0.4.0's **Server memory** bullet does.

## How a bullet reads

A bullet gives the effect and stops:

- **Shape**: Keep a Changelog headings (`### Added`, `### Changed`, `### Fixed`), each bullet `- **Label** — text`, one line, no hard wrap, no closing full stop. Bullets sit grouped by app within a section.
- **Length**: one or two short sentences, three at most. 0.4.0 averages 29 words a bullet; stay under that, and split or cut one past 40.
- **Label**: what the reader looks for, such as **Formulas in Sheets** or **Paths in Drive**, never a bare app name repeated down the list.
- **Words**: present tense, plain, about what a person sees or does. No "is now", no hedges, no em dash inside the text, no type, function, file, field or library names. "Saving a form someone else changed meanwhile is refused instead of overwriting their change", not "a stale form gets a 412".
- **Apps**: name the ones a change touches ("Docs, Sheets, Slides and Vector"), never "every app" unless it is.

Keep every fact a reader can act on: a menu path, a shortcut, a limit, a loss. Cut what doesn't change what they do:

- the how and the why, which live in the commit
- a qualifier for a rare case ("even within the same second", "also when its numbers have a format of their own")
- a second example, and a sentence that restates the first one's consequence
- what a person already expects, and what didn't change ("still adds one person at a time")

Merge bullets a reader would see as one change, such as two fixes to the same path bar.

## The marker `./eigen update` reads

`apps/api/src/cli/update-check.ts` matches a substring: a line containing `(breaking)` makes the update ask first. Put it in a label on purpose (`**Backups (breaking)**`), never in running text, where it would fire by accident. A migration needs no mark, as every update makes a Full backup first, except one of a chat's or document's own database: on S3 that backup leaves it out, so it stays migrated after a rollback.

## The intro is the GitHub release

`bun run release publish` posts the paragraph under the version heading as the whole GitHub release ([TESTING.md § A GitHub release says what changed in a few lines](../../../docs/TESTING.md#a-github-release-says-what-changed-in-a-few-lines)), and `./eigen update --check` shows it. Write it at release time, for someone who has never used Eigen: two to five plain sentences, no list and no internal names. It opens with the one thing the release is about and what people can do with it, then goes on in order of what matters to them. Leave out what doesn't fit that line, since a string of unrelated features is a list too. A note an updater needs, such as reloading open documents, closes it in one sentence. Until the release, `[Unreleased]` has no intro, and that note is the first `### Changed` bullet.

## Every claim is checked

Commit messages overclaim and speak from the code's side ("refreshes the owner's access list" is not the list the person you shared with sees), so back each bullet with the code that does it, check shortcuts, limits, counts and lists one by one, and make sure a claim holds for every case it names. Before a tag, check `[Unreleased]` against `git log` since the last tag.

On a polish pass, `[Unreleased]` gets the real work, its size first, and released sections get small consistency edits only.

## When you hand it back

Run `bun scripts/check-docs-links.ts` and `bunx --bun @biomejs/biome check CHANGELOG.md`. Report the bullet and word count before and after, beside the last five releases', what you merged or cut and why, and every claim you corrected, with its evidence (a commit or `file` and symbol).
