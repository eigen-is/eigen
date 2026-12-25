---
title: "Set up data validation"
description: "Restrict what can be entered in a cell by adding a drop-down list or a rule that checks the value before it is accepted."
type: how-to
tags: [sheets, data-validation, dropdown, rules]
related: [sheets/enter-and-edit-data, sheets/conditional-formatting]
order: 50
updated: 2026-12-24
---

Data validation controls what goes into a cell. Add a drop-down so people pick from a fixed set of options, or a rule that checks a number, a date, or a piece of text.

You make and change rules in a panel beside the grid.

## Add a drop-down list

1. Select the cells.
2. Open **Data → Data validation**. If the cells already have a rule, the panel shows the list of rules: click **Add rule** (the plus) at the top.
3. Under **Criteria**, keep **Drop-down**. If the cells already hold values, those are filled in as the options.
4. Type one option per line. Press **Enter** or click **Add another item** for the next one, or paste a list. A list holds up to 1,000 options. To use the values in other cells, choose **Drop-down (from a range)** instead, click in **Options from range**, and select them on the grid.
5. To give an option a color, click the circle at its left and pick one. **No color** takes it off.
6. Tick **Allow multiple selections** if people may pick more than one option. An option can't contain a comma then.
7. Click **Done**.

The cell shows a small arrow at its right edge. Click it to open the list. Once an option has a color, the cells show their values as colored pills, and an option without a color shows gray.

A list from a range follows its cells, as a formula does, when you rename their sheet, insert or delete rows and columns, or move the cells.

## Add a rule

1. Select the cells and open **Data → Data validation**.
2. Under **Criteria**, choose what the cells should hold: **Number**, **Whole number**, **Text**, **Text length**, or **Date**.
3. Choose a **Condition**, such as **Between** or **Equal to**, and enter the values to compare with.
4. Click **Done**.

In a cell with a **Date** rule, type the date with the year first or the month as a name, such as `2024-06-15` or `15 Jun 2024`.

If cells already hold values that break the rule, the panel says how many. On a computer, click **Show** to go to the next one.

To turn cells into tick boxes, see [Add tick boxes to cells](/support/sheets/tick-boxes).

## Choose what happens to a wrong value

Every rule has these two settings:

- **If the data is invalid**: **Reject the input** refuses a value that fails the rule. With **Show a warning**, the value is kept and its cell shows a red triangle in the top-left corner. Select the cell to see what the rule expects.
- **Show help text for a selected cell** shows a hint when someone selects the cell. Write it under **Help text**.

## Change or remove a rule

**Data → Data validation** lists every rule on the sheet when the selected cells have one. From a new rule, click the back arrow to get to the list. Rules on the selected cells are marked.

- **Change a rule**: click it, make your changes, and click **Done**.
- **Remove a rule from some cells**: click it, and change **Apply to range** so it leaves those cells out. Drag on the grid or type the range, with a comma between several ranges, such as `B2:B6, B9:B20`.
- **Delete a rule**: point at it and click the trash icon (**Delete rule**). **Remove all** deletes every data validation rule on the sheet.

The values in the cells stay. A cell has one rule at a time, so a new rule on the same cells replaces the old one there.

Copied cells take their rules along when you paste them into the same spreadsheet, in the same browser tab.
