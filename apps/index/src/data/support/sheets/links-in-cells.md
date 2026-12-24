---
title: "Put a link in a cell"
description: "Link a cell to a web page, to a range of cells, or to another sheet tab, then edit or remove that link."
type: how-to
tags: [sheets, links, hyperlinks, cells]
related: [sheets/enter-and-edit-data, sheets/multiple-tabs]
order: 140
updated: 2026-12-24
---

Link a cell to a web page, to a range of cells, or to another sheet tab in the same spreadsheet. The cell shows the text you choose, in blue with an underline, and the link stays with the cell when you move, sort, or fill it.

## Add a link

1. Select the cell.
2. Open the **Insert** menu and click **Link**.
3. In **Display text**, type what the cell should show. Left empty, the cell shows the address.
4. Pick where the link goes from **Link type**:
   - **Webpages**: type the address in **Link address**.
   - **Cell range**: the **Select cell range** box opens at once. Select the cells on the grid, or type a range such as `Sheet1!A1:C8`, and click **Select**. Back in the dialog, you can change the range in the **Cell range** field, or click the grid button beside it to pick again.
   - **Sheet**: choose a tab from the **Worksheet** list.
5. Click **Apply**.

A link to a range or a sheet follows the sheet when you rename it. A link to a range also follows its cells when you insert or delete rows or columns, and when you move all the cells it names together.

If you delete all the cells a link names, the link disappears and the cell keeps its text. Undo brings the link back.

If you delete the sheet a link goes to, the link stays in the cell, but it reads **Go to #REF!** and no longer takes you anywhere.

## Open a link

Hover over the cell, and a small card appears.

- For a web page, click **Open link**. The page opens in a new browser tab.
- For a cell range or another sheet, click **Go to** to jump there.

## Edit or remove a link

The same card has three icons on its right:

- The copy icon copies a web address.
- The pencil icon opens the **Edit link** dialog, where you change the text, the type, or the address. Click **Apply** to save.
- The broken-link icon removes the link. The cell keeps its text.
