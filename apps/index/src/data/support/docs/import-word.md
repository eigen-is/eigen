---
title: "Import a Word document"
description: "Replace the contents of a document with text, headings, and images from a .docx file."
type: how-to
tags: [docs, import, word, docx]
related: [docs/export, docs/create-and-edit, docs/page-setup]
order: 100
updated: 2026-12-03
---

You can import a `.docx` file into an open document. The import replaces everything in the document with the content from the Word file: its text and formatting, headings, lists, tables, page breaks, images, charts, and equations.

<div class="eigen-callout">

Importing replaces the entire document: its text, headers and footers, and page setup. Eigen saves a version of the document first, so you can get the previous content back from **File → Version history**. See [Restore a previous version of a document](/support/docs/doc-versions).

</div>

## Import from inside the document

1. Open the document in Docs.
2. Click **File** in the toolbar.
3. Click **Import…**.
4. In the **Import docx file** dialog, browse your Drive and select the `.docx` file you want to use, then click **Select**. To use a file from your computer instead, click **Upload from device**.
5. A dialog reminds you that the file replaces the whole document. Click **Import**, or **Cancel** to leave the document as it is.

The file's images count toward your drive's storage. If they don't fit in the space left, the import stops and the document stays as it was.

## Convert a Word file in Drive

If the `.docx` file is already in Drive and you want to turn it into a new document rather than overwrite an existing one:

1. Right-click the `.docx` file in Drive (or open its **⋮** menu).
2. Click **Convert to document**.

Eigen creates a new document in the same folder, with the same name as the Word file. The original `.docx` file stays in place.

## What comes across

Charts and equations stay charts and equations you can edit, a table of contents lists your document's headings, and endnotes become footnotes. Text boxes, the header and footer, page breaks, and the paper size and margins come across too.

Text keeps its formatting, but fonts become Eigen's own: Calibri or Arial shows in Inter, Times New Roman in Source Serif 4, and Courier New in JetBrains Mono. Headings take Eigen's heading sizes.

## What doesn't come across

After an import into an open document, a message counts what didn't come across.

- Comments aren't imported. The commented text stays.
- Tracked changes come in as if you had accepted them all.
- A watermark, or a letterhead picture behind the text from the header, is left out.
- A SmartArt graphic comes in as its text.
- An area, scatter, doughnut, or combo chart becomes a line that names the chart, for example **Scatter chart not imported**.
- A WMF, EMF, or BMP picture, which older Office files often use, shows as a broken image. You can delete it.

A password-protected Word file can't be imported. Open it in Word, remove the password, save it, and import it again.
