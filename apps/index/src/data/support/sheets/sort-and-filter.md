---
title: "Sort and filter data"
description: "Reorder rows by the values in a column, or add filters to hide the rows you don't need."
type: how-to
tags: [sheets, sort, filter, data]
related: [sheets/get-started, sheets/rows-and-columns]
order: 130
updated: 2026-11-25
---

Sorting rearranges your rows by the values in a chosen column. Filtering hides rows that don't match the values you pick, so you can focus on the data you care about. Both work on the same sheet at the same time.

## Sort a range

A sort moves each cell's contents, its formatting, and its link. Borders, data validation, and conditional formatting stay where they are. Hidden rows stay where they are too, whether you hid them or a filter did, and only the rows you can see change places.

### Quick sort

1. Highlight the range you want to sort.
2. Open the **Data** menu and hover over **Sort range**.
3. Choose **Ascending** to sort A to Z (or smallest to largest), or **Descending** to sort Z to A (or largest to smallest).

**Sort range** works on one selected range, so it stays grayed out until exactly one range is selected. Sheets sorts by the first column of your selection, the first row included. Rows with an empty cell in that column go to the bottom, whichever way you sort, and rows with the same value keep their order. To keep a header row in place, use **Custom sort**. You can also right-click a cell in the range and choose **Sort range A → Z** or **Sort range Z → A**.

### Custom sort

**Custom sort** lets you choose which columns to sort by, and whether your data has a header row.

1. Highlight the range you want to sort.
2. Open the **Data** menu, hover over **Sort range**, and click **Custom sort**.
3. Tick **Data has a header row** if the first row contains column names. Sheets leaves that row in place and uses the column names in the **Sort by** dropdown.
4. Choose the column to sort by from the **Sort by** dropdown.
5. Select **Ascending** or **Descending**.
6. To sort rows that have the same value in that column by another column, click **Add another sort column**, then choose its column and direction. Add as many as you need, or remove one with its **×** button.
7. Click **Sort**.

As with a quick sort, rows with an empty cell in a sort column go to the bottom.

<div class="eigen-callout">

Sorting does not work on a range that contains merged cells. Unmerge the cells first, then sort.

</div>

## Filter rows by value

A filter adds a dropdown arrow to each column header in your data. Click an arrow to choose which values that column should show, and rows that don't match are hidden.

### Turn on a filter

1. Click any cell in your data.
2. Open the **Data** menu and click **Create filter**.

The filter covers the whole table around that cell, up to the first empty row and column. A dropdown arrow appears in each header cell of the data range. The range is highlighted with a blue border.

To filter only some columns, select their header cells first. The filter takes those columns and every row of the table below them.

You can also right-click a cell and choose **Create a filter**.

### Choose which rows to show

1. Click the dropdown arrow in the column you want to filter.
2. A panel opens with the values found in that column. All values are checked (visible) by default.
3. Use the buttons at the top of the panel to change the whole selection at once:
   - **Check all**: shows every row.
   - **Clear**: hides every row.
   - **Inverse**: reverses your current selection.
4. To narrow the list, type in the search box below those buttons.
5. Untick individual values you want to hide.
6. Click **Apply**.

Rows hidden by the filter are still in your sheet. They come back the moment you change or remove the filter. Rows you hid yourself stay hidden, except those the filter hid as well.

### Filter by cell color or font color

If your cells have different background or font colors, you can filter by color instead of value.

1. Click the dropdown arrow on the column.
2. Hover over **Filter by color**.
3. A sub-panel shows the colors used in that column. Untick any color to hide rows with that color.
4. Click **Apply**.

### Sort from the filter dropdown

The filter dropdown also lets you sort the rows the filter shows by that column without leaving the panel. Click **Ascending sort** or **Descending sort** at the top of the dropdown. The rows the filter hides stay where they are.

### Remove the filter

To remove all filters at once, open the **Data** menu and click **Clear filter**. The dropdown arrows disappear and the rows the filter hid return.

To remove just one column's filter, click that column's dropdown arrow, click **Check all** so all values are ticked, and click **Apply**. The rows return, but the filter stays active on the other columns.
