---
title: "Insert, delete, and resize rows and columns"
description: "Add, remove, and resize rows and columns in a Sheets spreadsheet."
type: how-to
tags: [sheets, rows, columns, resize]
related: [sheets/create-and-edit, sheets/enter-and-edit-data]
order: 80
updated: 2026-12-01
---

You can add and remove rows and columns at any point, and adjust their size to fit your data. All of these actions are available from the menu bar or by right-clicking directly on the grid.

## Insert rows

**From the menu bar:**

1. Click the cell where you want the new row to appear.
2. Open **Insert → Row**.
3. Choose **Insert 1 row above** or **Insert 1 row below**.

**From the right-click menu:**

1. Right-click the row number of the row next to where you want the new row.
2. Choose **Insert 1 row above** or **Insert 1 row below**.

There is no end to fill up at the bottom of the grid. Scroll down past the last row, or move the selection past it with the arrow keys, and more rows appear. Columns work the same way to the right.

## Insert columns

**From the menu bar:**

1. Click the cell where you want the new column to appear.
2. Open **Insert → Column**.
3. Choose **Insert 1 column left** or **Insert 1 column right**.

**From the right-click menu:**

1. Right-click the column letter of the column next to where you want the new column.
2. Choose **Insert 1 column to the left** or **Insert 1 column to the right**.

## Delete rows

**From the menu bar:**

1. Click any cell in the row you want to remove.
2. Open **Edit → Delete → Row**.

**From the right-click menu:**

1. Click the row number on the left to select the whole row. You can hold Shift and click another row number to extend the selection.
2. Right-click the selected area and choose **Delete row**.

You cannot delete the last remaining row in a sheet.

## Delete columns

**From the menu bar:**

1. Click any cell in the column you want to remove.
2. Open **Edit → Delete → Column**.

**From the right-click menu:**

1. Click the column letter at the top to select the whole column. You can hold Shift and click another letter to extend the selection.
2. Right-click the selected area and choose **Delete column**.

You cannot delete the last remaining column in a sheet.

## Resize rows and columns by dragging

Move the pointer to the border between two row numbers on the left, or between two column letters at the top. The cursor changes to a resize handle. Drag the border to set the new size.

To set a column to fit its contents, double-click the right edge of the column letter. The column widens or narrows to fit the longest value in that column. A column with nothing in it goes back to the standard width.

## Set an exact size

1. Click a row number or column letter to select it.
2. Right-click the selection.
3. Choose **Resize the row** or **Resize the column**. Type a number in the dialog that opens, then click **Apply**. Row height accepts values from 1 to 545 px; column width accepts values from 1 to 2038 px.

## Hide and show rows or columns

To hide rows or columns you do not want to see at the moment:

1. Click a row number or column letter to select the whole row or column.
2. Right-click and choose **Hide row** or **Hide column**.

To bring them back, select the rows or columns on both sides of the hidden ones, so the selection spans them, then right-click and choose **Show hidden rows** or **Show hidden columns**.

<div class="eigen-callout">

A sheet has 1,048,576 rows and 16,384 columns, as in Excel. An insert or a paste that would push cells past the last row or column isn't made and shows a notice.

</div>
