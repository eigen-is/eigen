---
title: "Import an Excel file"
description: "Bring an .xlsx spreadsheet into Eigen Sheets: add its sheets to a spreadsheet, replace a spreadsheet with it, or convert a file already in Drive."
type: how-to
tags: [sheets, import, excel, xlsx, spreadsheet]
related: [sheets/get-started, sheets/export-spreadsheet]
order: 110
updated: 2026-12-03
---

You can bring an Excel workbook into Sheets in two ways: import it into a spreadsheet you have open, as new sheets or in place of its content, or convert an `.xlsx` file stored in Drive into a new spreadsheet.

## Import into an open spreadsheet

1. Open the spreadsheet.
2. Click **File** in the top-left of the menu bar.
3. Click **Import…**.
4. A dialog opens. You can either:
   - Browse your Drive to pick an `.xlsx` file you have already uploaded, then click **Select**.
   - Click **Upload from device** to pick an `.xlsx` file from your computer.
5. Choose how the workbook comes in, then click **Import**:
   - **Insert as new sheets** adds the workbook's sheets after the ones the spreadsheet has. This is the default.
   - **Replace spreadsheet** replaces the whole spreadsheet with the workbook.

When you insert, a sheet whose name the spreadsheet already uses gets "(Copy)" added to its name, so **Budget** comes in as **Budget(Copy)**. Formulas that point at that sheet follow the new name.

When you replace, Eigen saves a version of the spreadsheet first, so you can get the previous content back from **File → Version history**. See [See and restore previous versions of a file](/support/drive/file-versions).

## Convert an Excel file in Drive to a new spreadsheet

1. Open [Drive](/drive) and find the `.xlsx` file.
2. Right-click the file (or open the **⋮** menu) and choose **Convert to sheet**.

Drive creates a new spreadsheet in the same folder and opens it in Sheets. The original `.xlsx` file stays in place.

## What carries over

Every sheet comes across with its values, formulas, and formatting, including conditional formatting, data validation, frozen rows, hidden sheets, and [charts](/support/sheets/add-a-chart). A chart reads its cells, so it changes when you edit them. Formulas show the results Excel saved, and calculate again when you edit a cell they read.

A named range in a formula is replaced by the cells it stands for, so `=SUM(Sales)` comes in as `=SUM(Data!$A$1:$A$9)`.

Fonts become Eigen's own: Calibri or Arial shows in Inter, Times New Roman in Source Serif 4, and Courier New in JetBrains Mono.

## What does not carry over

After an import into an open spreadsheet, a message counts what didn't come across.

- Comments and notes.
- Images placed inside cells, and shapes such as text boxes.
- Area, scatter, doughnut, combo, and waterfall charts.
- Rules Sheets has no counterpart for, such as icon sets, or data validation with a custom formula.
- A formula Sheets can't calculate keeps the result Excel saved. A copy of it in another cell shows an error.

If you need these, keep the original `.xlsx` file in Drive as a reference copy.

A password-protected Excel file can't be imported. Open it in Excel, remove the password, save it, and import it again.
