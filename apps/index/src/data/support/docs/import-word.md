---
title: "Import a Word or OpenDocument file"
description: "Replace the contents of a document with text, headings, and images from a .docx or .odt file."
type: how-to
tags: [docs, import, word, docx, opendocument, odt, libreoffice]
related: [docs/export, docs/create-and-edit, docs/page-setup]
order: 100
updated: 2026-12-28
---

Bring a Word file (`.docx`) or an OpenDocument file (`.odt`), the format of LibreOffice, into a document you have open. Its text and formatting, headings, lists, tables, page breaks, images, charts, and equations come across.

<div class="eigen-callout">

Importing replaces the entire document: its text, headers and footers, and page setup. Eigen saves a version of the document first, so you can get the previous content back from **File → Version history**. See [Restore a previous version of a document](/support/docs/doc-versions).

</div>

## Import from inside the document

1. Choose **File → Import…**.
2. In the **Import document** dialog, select the file in your Drive and click **Select**. To use a file from your computer, click **Upload from device**.
3. A dialog reminds you that the file replaces the whole document. Click **Import**.

After the import, a message counts anything that didn't come across, and the tracked insertions and deletions of text that were accepted.

## Convert a file in Drive

To turn a `.docx` or `.odt` file in Drive into a new document instead:

1. Right-click the file in Drive (or open its **⋮** menu).
2. Click **Convert to document**.

Eigen creates a new document in the same folder, with the same name, and opens it. If something didn't come across, or tracked insertions or deletions of text were accepted, a message says so first; click **Open** to go to the document. The original file stays in place.

## What comes across

Charts and equations stay charts and equations you can edit, a table of contents lists your document's headings, and endnotes become footnotes. Text boxes, the header and footer, page breaks, and the paper size and margins come across too. Tracked changes come in as if you had accepted them all.

A cropped picture stays cropped, and the cut-off part is hidden, not removed. See [Crop an image](/support/docs/images-and-tables#crop-an-image).

Text keeps its formatting, but fonts become Eigen's own: Calibri or Arial shows in Inter, Times New Roman in Source Serif 4, and Courier New in JetBrains Mono.

To import a password-protected file, open it in Word or LibreOffice, remove the password, and save it first.
