---
title: "Format cells and numbers"
description: "Change the appearance of cells in Sheets: text style, number format, alignment, borders, and more."
type: how-to
tags: [sheets, formatting, cells, numbers, alignment, borders]
related: [sheets/conditional-formatting]
order: 60
updated: 2026-12-23
---

Change how cells look without changing the values in them. Everything is in the **Format** menu, and the quick-format buttons in the center of the toolbar do the most common things.

## Style, color, and alignment

Select the cells, then open the **Format** menu:

- **Text**: **Bold**, **Italic**, **Underline**, **Strikethrough**, the **Font**, and the **Text color**. Press **Ctrl+B**, **Ctrl+I**, or **Ctrl+U** (Mac: **⌘B**, **⌘I**, or **⌘U**) for bold, italic, or underline.
- **Font size**: the row grows taller to fit a larger size.
- **Fill color**: the background of the cells.
- **Alignment**: **Left**, **Center**, or **Right**, and **Top**, **Middle**, or **Bottom**.
- **Wrapping**: **Overflow** lets text spill into the next empty cell, **Wrap** makes the row taller to show all of it, and **Clip** cuts it off at the cell edge.
- **Text rotate**: tilt, stack, or rotate the text.
- **Borders**: choose which lines to draw, such as **All borders** or **Outside border**. **No border** removes them, and **Custom border…** sets their color and style.

## Format part of a cell's text

1. Double-click the cell, or select it and press **F2**.
2. Select the words you want to change.
3. Press **Ctrl+B** (Mac: **⌘B**) for bold, or pick a style, font, size, or color from **Format → Text**, **Format → Font size**, or the quick-format buttons.
4. Press **Enter** to save the cell.

## Number format

A number format changes how a value is shown, not the value itself. Typing an amount or a date, such as `€5` or `15 Jun 2024`, sets one for you. See [Enter and edit data](/support/sheets/enter-and-edit-data). Typing another kind of number can change it again: `7` typed over a date shows `7`, and `$5` typed over euros shows dollars. To choose one yourself, select the cells, open **Format → Number**, and choose one:

| Format | What it shows |
|--------|--------------|
| **Automatic** | Numbers the way Excel's General format shows them |
| **Plain text** | The value with no formatting |
| **Number** | Two decimal places with a thousands separator, such as `1,000.12` |
| **Percent** | The value times 100 with a % sign, such as `10.12%` |
| **Scientific** | Scientific notation, such as `1.01E+03` |
| **Accounting** | Currency symbol, two decimal places, negatives in brackets, such as `€ (1,000.12)` |
| **Financial** | Two decimal places, negatives in brackets, such as `(1,000.12)` |
| **Currency** | Currency symbol and the value, such as `€1,000.12` |
| **Currency rounded** | Currency symbol and a whole number, such as `€1,000` |
| **Date** | Day, month, and year, such as `26/09/2008` |
| **Time** | A 24-hour time, such as `15:59:00` |
| **Date time** | Date and time, such as `26/09/2008 15:59:00` |
| **Duration** | Elapsed time that counts past 24 hours, such as `24:01:00` |

For another format, choose **Custom currency**, **Custom date and time**, or **Custom number format** at the bottom of the menu. Build the format or pick one from the list, then click **Apply**.

## Merge cells

1. Select the cells.
2. Open **Format → Merge cells** and choose **Merge all**, **Merge horizontally** (each row on its own), or **Merge vertically** (each column on its own).

The merged cell keeps only the first value, reading across from the top-left cell. The values in the other cells are discarded. To split it again, choose **Format → Merge cells → Unmerge**.

Keep merged cells out of a range you want to sort or filter.

## Clear formatting

Select the cells and choose **Format → Clear formatting**, or press **Ctrl+\\** (Mac: **⌘\\**). The styles, number formats, colors, alignment, and borders go. The values, links, and comments stay.
