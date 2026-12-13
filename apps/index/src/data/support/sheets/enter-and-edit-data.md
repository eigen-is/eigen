---
title: "Enter and edit data"
description: "Type into cells, edit their contents, clear them, and fill a range or a series in Sheets."
type: how-to
category: Basics
tags: [sheets, cells, data, editing, keyboard, formula-bar]
related: [sheets/get-started, sheets/create-and-edit, sheets/formulas]
order: 30
updated: 2026-12-13
---

Type text, numbers, and formulas into any cell, change them later, and fill a range in one go. Changes are saved automatically.

## Type into a cell

1. Click the cell.
2. Start typing.
3. Press **Enter** to confirm and move to the next row. Press **Escape** to cancel instead.

To start a new line inside the cell, press **Alt+Enter** (Mac: **⌥+Enter**) while you type.

## Edit a cell

Double-click the cell, or select it and press **F2**. You can also click the formula bar below the menu bar and edit there. Press **Enter** when you're done.

<div class="eigen-callout">

If you select a cell and start typing, the new text **replaces** what the cell holds. To add to it, open the cell with a double-click or **F2** first.

</div>

## Clear cells

Select the cells and press **Delete** or **Backspace**. The values, formulas, and links go, and the cells keep their formatting. To remove the formatting too, use **Format → Clear formatting**.

## Fill down or fill right

Select a range that starts with the cells you want to copy. Press **Ctrl+D** (Mac: **⌘D**) to fill down, or **Ctrl+R** (Mac: **⌘R**) to fill right.

Each cell gets the value or formula, formatting, borders, and link of its source. Formulas adjust their cell references, as they do when you copy them.

## Continue a series

Drag the small square at the bottom-right corner of a selection. Sheets continues the series the selected cells start:

- Two or more numbers continue their step, so 1 and 2 go on as 3, 4, 5. A single number is copied.
- Dates continue by their step, or by month when they are months apart.
- Text with a number counts on, so Item 1 goes on as Item 2, and 1st as 2nd.
- Day and month names continue, so Mon goes on as Tue, and JAN as FEB.

Drag up or to the left to count down. Formulas are copied, as with **Ctrl+D**.

To take back a change, press **Ctrl+Z** (Mac: **⌘Z**).
