---
title: "Apply conditional formatting"
description: "Color cells automatically based on their values by adding conditional formatting rules in Sheets."
type: how-to
tags: [sheets, formatting, conditional formatting, color]
related: [sheets/format-cells]
order: 70
updated: 2026-12-21
---

Conditional formatting colors a cell when its value meets a rule you set. Highlight values above a threshold, pick out duplicates, or shade a range by the spread of its values.

You make and change rules in a panel beside the grid. The cells show a rule while you edit it, and nothing is saved until you click **Done**.

## Highlight cells that match a rule

1. Select the cells.
2. Open **Format → Conditional formatting**. If the cells already have a rule, the panel shows the list of rules: click **Add rule** (the plus) at the top.
3. Keep **Highlight**, and choose a condition under **Format cells if**, such as **Greater than**, **Text contains**, or **Duplicate value**.
4. Enter the value to compare with. To compare with another cell, start with `=`, such as `=B1`. Write `=$B$1` to compare every cell with that same cell.
5. Under **Style**, click a ready style, or pick your own **Text color** and **Fill**. Turn on **Bold**, **Italic**, **Underline** or **Strikethrough** to change the text too.
6. Click **Done**.

Tick **Stop if true** to keep the rules below this one in the list from formatting the cells it matches.

To change which cells the rule covers, click in **Apply to range** and drag on the grid, or type the range. Separate several ranges with a comma, such as `B2:B6, D2:D6`.

## Highlight the top or bottom values

Choose **Top and bottom** in the panel. Under **Format cells if**, pick **Top**, **Bottom**, **Top percent**, or **Bottom percent** and enter how many, or pick **Above average** or **Below average**.

## Shade cells by value

- **Color scale** shades the cells with a gradient, from a color for the lowest value to one for the highest. **Reverse** swaps them. Under **Minpoint**, **Midpoint** and **Maxpoint**, choose where each color stands: at **Min value** or **Max value**, or at a **Number**, **Percent** or **Percentile** you enter. To read the value from a cell, enter a formula, such as `=F1`. A **Midpoint** of **None** leaves out the middle color.
- **Data bar** draws a bar inside each cell that grows with its value.

Click a ready set of colors, or pick each color yourself.

## Use a formula

Choose **Formula** to color cells by a formula of your own, for example to color a whole row by the value in one of its columns. Write the formula for the first cell of the range. With the range `A1:D20`, `=$A1>10` colors every row whose column A holds more than 10.

## Change, reorder, or delete rules

**Format → Conditional formatting** lists every rule on the sheet when the selected cells have one. From a new rule, click the back arrow to get to the list. Rules on the selected cells are marked, and pointing at a rule outlines its cells on the grid.

- **Change a rule**: click it.
- **Reorder rules**: point at a rule and click **Move up** or **Move down**. Where two rules clash on a cell, the top one wins.
- **Delete a rule**: point at it and click the trash icon (**Delete rule**). **Remove all** deletes every conditional formatting rule on the sheet.
