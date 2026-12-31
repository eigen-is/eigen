---
title: "Enter and edit data"
description: "Type into cells, edit their contents, clear them, and fill a range or a series in Sheets."
type: how-to
category: Basics
tags: [sheets, cells, data, editing, keyboard, formula-bar]
related: [sheets/get-started, sheets/create-and-edit, sheets/formulas]
order: 30
updated: 2026-12-31
---

Type text, numbers, and formulas into any cell, change them later, and fill a range in one go. Changes are saved automatically.

## Type into a cell

1. Click the cell.
2. Start typing.
3. Press **Enter** to confirm and move to the next row. Press **Escape** to cancel instead.

To start a new line inside the cell, press **Alt+Enter** (Mac: **⌥+Enter**) while you type.

## Type amounts, dates, and times

Sheets recognizes these as you type them, and gives the cell a matching number format:

| Type | The cell shows |
|------|----------------|
| `€5` or `5 €` | `€5.00` or `5.00 €` |
| `(5)` | `-5` |
| `25%` | `25%` |
| `15 Jun 2024` or `June 15, 2024` | The date as you typed it |
| `15 June` | That day in the current year |
| `2024-06-15` | `2024-06-15` |
| `14:30` | A time |
| `25:00` | A duration of 25 hours |

Use a point for decimals and a comma for thousands, as in `€1,234.50`. Write the month as an English name, or start with the year. An amount such as `€12,50` or a date such as `5/1/2026` stays text, and a sum skips it. So does a date before 1900.

To keep a number or a date as text, type `'` in front of it, or choose **Format → Number → Plain text** first. The `'` shows in the formula bar and while you edit the cell, not in the grid.

A number of more than 15 digits, such as a card or ID number, stays text without a `'`, so it keeps every digit. A sum skips it. To type an amount that long, use commas, as in `1,000,000,000,000,000`.

## Edit a cell

Double-click the cell, or select it and press **F2**. You can also click the formula bar below the menu bar and edit there. Press **Enter** when you're done.

A code from a file, such as `007`, stays as it is when you leave the cell without a change, but once you edit it, it is read as typed, so type `'` in front of it to keep it text.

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
