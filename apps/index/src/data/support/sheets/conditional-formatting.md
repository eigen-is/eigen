---
title: "Apply conditional formatting"
description: "Color cells automatically based on their values by adding conditional formatting rules in Sheets."
type: how-to
tags: [sheets, formatting, conditional formatting, color]
related: [sheets/format-cells]
order: 70
updated: 2026-12-13
---

Conditional formatting colors a cell when its value meets a rule you set. Highlight values above a threshold, pick out duplicates, or shade a range by the spread of its values.

## Highlight cells that match a rule

1. Select the cells.
2. Open **Format → Conditional formatting → Highlight cell rules** and choose a condition, such as **Greater than**, **Text contains**, or **Duplicate value**.
3. Enter the value to compare with. To compare with another cell, start with `=`, such as `=B1`. Write `=$B$1` to compare every selected cell with that same cell.
4. Tick **Text color** or **Cell color**, and click the swatch next to it to pick a color.
5. Click **Apply**.

## Highlight the top or bottom values

**Item selection rules**, in the same menu, highlights the **Top 10**, the **Last 10%**, or the cells **Above average** or **Below average**. For a top or bottom rule, change the number in the dialog to highlight more or fewer cells. Then set the colors and click **Apply**.

## Shade cells by value

Select a range, open **Format → Conditional formatting**, and pick a preset:

- **Color scale** shades the cells with a gradient: one color for high values, another for low ones.
- **Data bar** draws a bar inside each cell that grows with its value.

The cells change straight away.

## View and delete rules

**Format → Conditional formatting → Manage rules** lists every rule on the sheet, with a color preview and the range it applies to. To delete a rule, click the trash icon next to it, then **Delete**.

To remove all conditional formatting from the sheet, choose **Format → Conditional formatting → Delete rule → Delete sheet rules**.
