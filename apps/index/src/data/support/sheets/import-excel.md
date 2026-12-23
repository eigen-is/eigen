---
title: "Import an Excel file"
description: "Bring an .xlsx spreadsheet into Eigen Sheets: add its sheets to a spreadsheet, replace a spreadsheet with it, or convert a file already in Drive."
type: how-to
tags: [sheets, import, excel, xlsx, spreadsheet]
related: [sheets/get-started, sheets/export-spreadsheet]
order: 110
updated: 2026-12-23
---

Bring an Excel workbook into Sheets. Import it into a spreadsheet you have open, or convert an `.xlsx` file in Drive into a new spreadsheet.

## Import into an open spreadsheet

1. Open the spreadsheet and choose **File → Import…**.
2. Pick an `.xlsx` file from your Drive and click **Select**, or click **Upload from device** to pick one from your computer.
3. Choose how the workbook comes in, then click **Import**:
   - **Insert as new sheets** adds its sheets after the ones the spreadsheet has.
   - **Replace spreadsheet** replaces the whole spreadsheet with the workbook.

Before it replaces, Eigen saves a version of the spreadsheet, so you can get the old content back from **File → Version history**. See [See and restore previous versions of a file](/support/drive/file-versions).

When you insert, a sheet whose name is already taken gets "(Copy)" added, so **Budget** comes in as **Budget(Copy)**.

## Convert an Excel file in Drive

1. Open [Drive](/drive) and find the `.xlsx` file.
2. Right-click the file (or open its **⋮** menu) and choose **Convert to sheet**.

Drive creates a new spreadsheet in the same folder and opens it in Sheets. The original `.xlsx` file stays in place.

## What comes across

Every sheet comes across with its values, formulas, and formatting, including conditional formatting, data validation, frozen rows, hidden sheets, and [charts](/support/sheets/add-a-chart). Formulas show the results Excel saved, and calculate again when you edit a cell they read.

A cropped picture stays cropped, and the cut-off part stays in the spreadsheet: anyone who can open it or its public link, or who has an Excel, PDF, or web page file downloaded from it, can still get the whole photo.

Fonts become Eigen's own: Calibri or Arial shows in Inter, Times New Roman in Source Serif 4, and Courier New in JetBrains Mono.

After an import into an open spreadsheet, a message counts what didn't come across, such as comments. Keep the original `.xlsx` file in Drive if you need those.

To import a password-protected file, open it in Excel, remove the password, and save it first.
