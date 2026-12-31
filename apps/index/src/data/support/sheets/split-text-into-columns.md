---
title: "Split text into columns"
description: "Split one column of text into several columns, using a separator such as a comma, a space, or a character you choose."
type: how-to
tags: [sheets, split text, data, columns]
related: [sheets/sort-and-filter, sheets/rows-and-columns]
order: 135
updated: 2026-12-31
---

If one column holds values that belong in several, such as `Ada,Lovelace` in a single cell, split them apart. Sheets cuts each cell at the separator you pick and writes the pieces across the row.

## Split a column

1. Select the cells you want to split. Sheets splits the first column of the selection.
2. Open the **Data** menu and click **Split text**.
3. Under **Separators**, tick every separator your text uses: **Tab**, **Semicolon**, **Comma**, or **Space**. For anything else, type the character in the box beside **Other**.
4. Tick **Treat consecutive separators as one** if two separators in a row should count as one. Without it, `Ada,,Lovelace` gives you an empty column in the middle.
5. Check the **Preview** table, which shows the result as you change the separators.
6. Click **Apply**.

The first piece of each cell stays in the original cell. The rest land in the cells to its right, one per column. Merged cells in those rows come apart to make room.

Rows hidden by a filter are left as they are, and the preview leaves them out.

## The columns on the right

Sheets writes the pieces into the cells already to the right, so anything there is replaced. If those cells hold values, a **Replace data?** dialog names them first. Click **Replace** to go ahead, or **Cancel** to leave the sheet as it is.

<div class="eigen-callout">

To keep what is on the right, insert empty columns before you split. Right-click a column letter and choose **Insert 1 column to the left** once for each extra piece.

</div>
