---
title: "Set up data validation"
description: "Restrict what can be entered in a cell by adding a dropdown list or a rule that checks the value before it is accepted."
type: how-to
tags: [sheets, data-validation, dropdown, rules]
related: [sheets/enter-and-edit-data, sheets/conditional-formatting]
order: 50
updated: 2026-12-13
---

Data validation controls what goes into a cell. Add a dropdown so people pick from a fixed set of options, or a rule that checks a number, a date, or a piece of text.

## Add a dropdown list

1. Select the cells.
2. Open the **Data** menu and click **Data validation**.
3. Under **Validation condition**, choose **Drop-down list**.
4. Type the options separated by commas, such as `Yes,No,Maybe`. To use the values in other cells, click the grid icon next to the field and select them.
5. Tick **Allow multiple selection** if people may pick more than one option.
6. Click **Apply**.

The cell shows a small arrow at its right edge. Click it to open the list.

## Add a rule

1. Select the cells and open **Data → Data validation**.
2. Under **Validation condition**, choose what the cells should hold: **Number**, **Whole number**, **Decimal number**, **Text length**, **Text**, or **Date**.
3. Choose a condition, such as **Between** or **Equal to**, and enter the values to compare with.
4. Click **Apply**.

To turn cells into tick boxes, choose **Checkbox**. See [Add tick boxes to cells](/support/sheets/tick-boxes).

## Choose what happens to a wrong value

Two options at the bottom of the dialog apply to every rule:

- **Prohibit input when input data is invalid** refuses a value that fails the rule. Without it, the value is kept and its cell shows a red triangle in the top-left corner. Select the cell to see what the rule expects.
- **Show prompt when the cell is selected** shows a hint when someone selects the cell. Write the hint in the field that appears.

## Remove a rule

1. Select the cells.
2. Open **Data → Data validation**.
3. Click the trash icon (**Remove validation**) in the bottom-left corner.

Copied cells take their rules along when you paste them in the same browser tab.
