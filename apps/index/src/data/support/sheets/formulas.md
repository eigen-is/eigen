---
title: "Use formulas and functions"
description: "Write formulas in cells, use built-in functions, and get help from the autocomplete and function browser."
type: how-to
category: Formulas
tags: [sheets, formulas, functions, autocomplete]
related: [sheets/get-started, sheets/enter-and-edit-data]
order: 40
updated: 2026-12-23
---

A formula calculates a value from other cells. Sheets updates the result whenever those cells change.

## Write a formula

1. Click the cell where you want the result.
2. Type `=` and then the formula. For example, `=A1+A2` adds those two cells, and `=SUM(A1:A10)` adds up the ten cells in the range.
3. Press **Enter**. The cell shows the result.

While you type a formula, click a cell to put its reference in, or drag to add a range. Sheets colors the cells the formula reads, so you see what it covers.

To keep a reference fixed when you copy the formula to another cell, put the cursor on it and press **F4**. It cycles through `A1`, `$A$1`, `A$1`, and `$A1`. A `$` locks the part after it.

## How the result looks

A formula takes its number format from the cells it uses. A sum of euros shows euros, a date plus 30 shows a date, and `=TODAY()` shows today's date. A cell that already has a number format keeps it, except a date or time format that the old formula gave. A date at the top of a range, such as a `Jan 2026` header above amounts, doesn't count.

If you format the cells after you write the formula, the result stays a plain number. Choose a format for it under **Format → Number**.

## Pick a function from the list

As soon as you type a letter after the `=`, a list of matching functions appears. Use the **↑** and **↓** keys to move through it, and press **Enter** or **Tab** to insert one. A hint under the cell shows how the function is written and what each argument means.

## Add a sum in one click

Open **Insert → Auto SUM** and choose **Sum (SUM)**, **Average**, **Count**, **Max**, or **Min**. Sheets fills in the most likely range. Change it if you need to, then press **Enter**.

## Find a function

1. Open **Insert → Auto SUM → More functions…**
2. Type a name or description in the **Search function** box, or pick a category from **Or select a category**.
3. Click a function and click **Insert**.

The cell opens with the function and an opening bracket, ready for its arguments.

## Change a formula

Double-click the cell, or select it and click the formula bar. Edit the formula and press **Enter**.

A formula that names a deleted cell or sheet shows `#REF!`. **Undo** brings it back, until someone else edits the spreadsheet.
