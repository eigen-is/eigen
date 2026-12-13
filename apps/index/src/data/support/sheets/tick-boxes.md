---
title: "Add tick boxes to cells"
description: "Turn cells into tick boxes you can click, and read the TRUE or FALSE value each one holds."
type: how-to
tags: [sheets, tick boxes, checkboxes, data-validation]
related: [sheets/data-validation, sheets/enter-and-edit-data]
order: 55
updated: 2026-12-13
---

A tick box turns a cell into a box you click instead of typing `TRUE` or `FALSE`. Use them for checklists, or for a column that marks which rows are done.

## Turn cells into tick boxes

1. Select the cells.
2. Open the **Insert** menu and click **Tick box**.

Empty cells show an empty box. Cells that already hold `TRUE` or `FALSE` keep their value, so your data stays as it was.

## Tick and untick

Click the box to switch the cell between `TRUE` and `FALSE`. Clicking elsewhere in the cell selects it without flipping it. With the cell selected, press **Space** or **Enter** to toggle it from the keyboard.

A ticked box is the value `TRUE`, so a `TRUE` that arrives another way, such as from a formula or a paste, shows a ticked box too. A cell that holds something else, such as a word, shows the word with a red triangle in its top-left corner. Type `TRUE` or `FALSE` to get the box back.

## Use your own values

To use another pair, such as `Yes` and `No`, choose **Checkbox** in **Data → Data validation** and fill in the **Selected** and **Not selected** values. See [Set up data validation](/support/sheets/data-validation).

## Remove tick boxes

1. Select the cells.
2. Open **Data → Data validation**.
3. Click the trash icon (**Remove validation**) in the bottom-left corner.

The boxes go away and the values stay, so a ticked cell now reads `TRUE`. To clear those too, press Delete.
