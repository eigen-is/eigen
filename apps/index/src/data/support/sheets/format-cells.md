---
title: "Format cells and numbers"
description: "Change the appearance of cells in Sheets: text style, number format, alignment, borders, and more."
type: how-to
tags: [sheets, formatting, cells, numbers, alignment, borders]
related: [sheets/conditional-formatting]
order: 60
updated: 2026-12-11
---

Sheets lets you change how cells look without changing the values inside them. You can apply text styles, number formats, colors, borders, and alignment from the **Format** menu in the toolbar.

All formatting requires edit access to the spreadsheet. The quick-format buttons in the center of the toolbar are hidden when the spreadsheet is read-only.

As the toolbar gets narrower, for example when a side panel is open, the quick-format buttons fold away from the right: alignment first, then the colors, then the rest. Everything they do stays in the **Format** menu.

## Text style

To change how text looks in one or more cells:

1. Select the cells you want to format.
2. Open **Format → Text**.
3. Choose from the available styles:
   - **Bold**: makes the text heavier.
   - **Italic**: tilts the text.
   - **Underline**: adds a line under the text.
   - **Strikethrough**: draws a line through the text.
4. To change the font family, open **Format → Text → Font** and pick a font from the list.
5. To change the text color, open **Format → Text → Text color** and pick a color from the picker.

On a computer, the menu shows the shortcut next to each style that has one: **Ctrl+B** (Mac: **⌘B**) for bold, **Ctrl+I** (Mac: **⌘I**) for italic and **Ctrl+U** (Mac: **⌘U**) for underline.

## Font size

1. Select the cells.
2. Open **Format → Font size** and choose a size: 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, or 72.

The row grows taller to fit a larger size, and shrinks back for a smaller one, but never below its normal height. A row whose height you set yourself keeps it.

## Format part of a cell's text

One cell can mix styles, such as a single bold word in a sentence.

1. Double-click the cell, or select it and press **F2**, to edit it.
2. Select the words you want to change.
3. Press **Ctrl+B** (Mac: **⌘B**) for bold, **Ctrl+I** (Mac: **⌘I**) for italic or **Ctrl+U** (Mac: **⌘U**) for underline. The font, the font size, **Bold**, **Italic** and **Text color** in the quick-format bar work too, and so do **Format → Text** and **Format → Font size**.
4. Press **Enter** to save the cell.

With no words selected, a style applies to the text you type next. Text you paste while you edit comes in as plain text, in the style at your cursor. Text you type or paste over selected words takes the style of the first selected letter. While you edit, the quick-format bar shows the style of the text at your cursor.

## Number format

Number formatting controls how a value is displayed. The stored value does not change. A formula whose result is text, such as `="005"`, shows that text under any format, and the format applies again when the formula gives a number.

1. Select the cells.
2. Open **Format → Number** and choose a format:

   | Format | What it shows |
   |--------|--------------|
   | **Automatic** | Shows numbers the way Excel's General format does: up to 11 characters, with scientific notation for very large or very small numbers |
   | **Plain text** | Shows the raw value with no formatting |
   | **Number** | Two decimal places with a thousands separator (e.g. `1,000.12`) |
   | **Percent** | Multiplies by 100 and adds a % sign (e.g. `10.12%`) |
   | **Scientific** | Scientific notation (e.g. `1.01E+03`) |
   | **Accounting** | Currency symbol, two decimal places, negatives in brackets (e.g. `€ (1,000.12)`) |
   | **Financial** | Two decimal places, negatives in brackets (e.g. `(1,000.12)`) |
   | **Currency** | Currency symbol followed by the value (e.g. `€1,000.12`) |
   | **Currency rounded** | Currency symbol and a whole number (e.g. `€1,000`) |
   | **Date** | Day, month, and year (e.g. `26/09/2008`) |
   | **Time** | Hours, minutes, and seconds on a 24-hour clock (e.g. `15:59:00`) |
   | **Date time** | Date and time combined (e.g. `26/09/2008 15:59:00`) |
   | **Duration** | Elapsed time in hours, minutes, and seconds, counting past 24 hours (e.g. `24:01:00`) |

3. For a format that isn't in the list, open **Custom currency**, **Custom date and time**, or **Custom number format** at the bottom of the **Number** submenu. Build the format in the dialog, or pick one from its list, then click **Apply**.

## Cell color

### Fill color

1. Select the cells.
2. Open **Format → Fill color** and pick a color from the picker.

On a wide enough toolbar, you can also use the fill color button (the highlighter icon) in the quick-format bar in the center of the toolbar.

### Text color

1. Select the cells.
2. Open **Format → Text → Text color** and pick a color.

On a wide enough toolbar, the text color button (a letter icon with a color stripe beneath it) is also in the quick-format bar.

## Alignment

### Horizontal alignment

1. Select the cells.
2. Open **Format → Alignment** and choose **Left**, **Center**, or **Right**.

On a wide enough toolbar, the three alignment buttons in the quick-format bar in the center of the toolbar do the same thing.

### Vertical alignment

1. Select the cells.
2. Open **Format → Alignment** and choose **Top**, **Middle**, or **Bottom**.

A cell you haven't aligned sits at the bottom, as in Excel and Google Sheets.

## Text wrapping

By default, text that is wider than a cell overflows into the next empty cell. You can change this:

1. Select the cells.
2. Open **Format → Wrapping** and choose an option:
   - **Overflow**: text spills into the next empty cell (the default behavior).
   - **Wrap**: the row grows taller to show all the text inside the cell, and shrinks back when you turn wrapping off. Numbers and dates stay on one line and are cut off at the cell edge.
   - **Clip**: text is cut off at the cell edge.

## Text rotation

To rotate text inside a cell:

1. Select the cells.
2. Open **Format → Text rotate** and choose a preset: **None**, **Tilt up**, **Tilt down**, **Stack vertically**, **Rotate up**, or **Rotate down**.

## Borders

To add or remove borders around cells:

1. Select the cells.
2. Open **Format → Borders** and choose a border type:
   - **Top border**, **Bottom border**, **Left border**, **Right border**: adds a border to one side only.
   - **No border**: removes all borders from the selection.
   - **All borders**: adds borders around and between every cell in the selection.
   - **Outside border**: adds a border around the outer edge of the selection only.
   - **Inside border**: adds borders between cells, but not around the outer edge.
   - **Horizontal borders** or **Vertical borders**: adds borders in one direction only.
   - **Slash border**: draws a diagonal line across each cell.

To set a custom border color or line style, point to **Custom border…** at the bottom of the **Borders** submenu and pick a color and a style. The settings apply the next time you click a border type.

## Merge cells

Merging combines several cells into one. The first value, reading across the rows from the top-left cell, is kept in the merged cell; the values in the other cells are discarded. The merged cell takes the look of the top-left cell.

1. Select the cells to merge.
2. Open **Format → Merge cells** and choose an option:
   - **Merge all**: merges the entire selection into one cell.
   - **Merge horizontally**: merges each row in the selection separately.
   - **Merge vertically**: merges each column in the selection separately.

To split merged cells back apart, select the merged cell and choose **Format → Merge cells → Unmerge**. Choosing a merge option on a selection that already holds merged cells unmerges them too. A selection that covers only part of a merged cell, or two selections that overlap, merge nothing, and a notice says why. **Unmerge** also splits a merged cell the selection covers only part of.

<div class="eigen-callout">

Merging cells can break sorting, filtering, and some formulas. Avoid merging cells inside a data range you intend to sort or filter.

</div>

## Clear formatting

To remove formatting from a selection without changing the values:

1. Select the cells.
2. Open **Format → Clear formatting**, or press **Ctrl+\\** (Mac: **⌘\\**).

Clearing formatting removes text styles, number formats, colors, alignment settings, and borders, as in Excel, including any style set on part of a cell's text. It keeps the cell values, links, and comments.
