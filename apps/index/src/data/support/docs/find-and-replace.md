---
title: "Find and replace text"
description: "Search the document you have open, step through the matches, and replace them one at a time or all at once."
type: how-to
category: Basics
tags: [docs, search, find, replace, editing]
related: [docs/create-and-edit, docs/comments, getting-started/search-and-command-palette]
crossSections: [sheets]
order: 25
updated: 2026-12-31
---

The find bar searches the file you have open, and can replace what it finds. It works the same way in Docs, Sheets, Slides, Stickies boards, drawings, and the text and code editors in Drive.

## Find text

1. Press **⌘F** on a Mac, or **Ctrl+F** on Windows and Linux. You can also choose **Find** from the **Edit** menu.
2. Type your term. The matches light up as you type, and the box counts them: **1 of 12** means you're on the first of twelve.
3. Press **Enter** for the next match, or **Shift+Enter** for the previous one.

The search covers the whole file: every tab in Sheets, every slide in Slides, and the footnotes in Docs.

To narrow the matches, use the toggles at the right end of the **Find** box: **Match case**, **Whole word**, and **Regex**.

Press **Esc** to close the bar. Your term is remembered for the next time.

## Replace what you find

Replace works in Docs, Sheets, and the text and code editors in Drive, in a file you can edit.

1. Press **⇧⌘H** on a Mac (**Ctrl+H** on Windows and Linux), or choose **Find and replace** from the **Edit** menu.
2. Type the term you want to change, and the new text in the **Replace** box.
3. Click **Replace** to change the current match and move on to the next one, or **All** to change every match.

Turn on **Preserve case** to give each replacement the capitalization of the text it replaces. A replace is an ordinary edit: press **⌘Z** (**Ctrl+Z**) to undo it.

In Sheets, a replace rewrites the contents of a cell. Cells holding a formula keep it, and some dates and percentages stay as they are too. See [Create and edit a spreadsheet](/support/sheets/create-and-edit#find-and-replace).

## Search the comments as well

The find bar searches the text of the file. To search its comments too, press **⌘K** (**Ctrl+K**) while the file is open and type `doc:` followed by your term. Matches in comment threads appear under **In comments**. See [Find anything with search and the command palette](/support/getting-started/search-and-command-palette).
