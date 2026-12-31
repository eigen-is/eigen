---
title: "Sort and filter data"
description: "Reorder rows by the values in a column, or add filters to hide the rows you don't need."
type: how-to
tags: [sheets, sort, filter, data]
related: [sheets/get-started, sheets/rows-and-columns]
order: 130
updated: 2026-12-31
---

Sort rows by the values in a column, or filter them to show only the rows you care about. Both work on the same sheet at the same time.

## Sort a range

1. Select the range you want to sort.
2. Open the **Data** menu and point to **Sort range**.
3. Choose **Ascending** (A to Z, smallest first) or **Descending** (Z to A, largest first).

Sheets sorts by the first column of your selection, the first row included. Rows with an empty cell in that column go to the bottom. A sort moves each cell's contents, formatting, and link, and hidden rows stay where they are.

Unmerge any merged cells in the range before you sort.

## Sort by more columns

1. Select the range, open **Data → Sort range**, and click **Custom sort**.
2. Tick **Data has a header row** if the first row holds column names. That row stays in place.
3. Choose a column from **Sort by**, and **Ascending** or **Descending**.
4. To sort rows with the same value by another column, click **Add another sort column** and choose its column and direction.
5. Click **Sort**.

## Filter rows

1. Click any cell in your data.
2. Open the **Data** menu and click **Create filter**.

The filter covers the whole table around that cell, and each header cell gets a dropdown arrow. To show only some rows:

1. Click the arrow in the column you want to filter.
2. Untick the values you want to hide. The search box finds a value or a date by what you see, such as `april` or `24/04`. **Check all**, **Clear**, and **Inverse** change everything in the list, or only what the search found. A minus in a box means that some of its rows are hidden.
3. Click **Apply**.

The hidden rows are still in your sheet, and come back when you change or remove the filter. To filter by the color of the cells or their text, point to **Filter by color** in the same dropdown.

To filter by a rule instead, click **Filter by condition**, pick one such as **Greater than** or **Date is after**, enter a value such as `€5`, `25%`, or `15 Jun 2024`, and click **Apply**.

**Ascending sort** and **Descending sort** at the top of the dropdown sort the rows the filter shows.

## Remove a filter

Open the **Data** menu and click **Clear filter**. The arrows disappear and every row the filter hid comes back.

To clear one column's filter, open its dropdown, leave the search box empty, click **Check all**, and click **Apply**. If the column has a condition, those two do nothing until you pick **None** under **Filter by condition**: do that first, then click **Check all** and **Apply**.
