---
title: "Import an Excel or OpenDocument file"
description: "Bring an .xlsx or .ods spreadsheet into Eigen Sheets: add its sheets to a spreadsheet, replace a spreadsheet with it, or convert a file already in Drive."
type: how-to
tags: [sheets, import, excel, xlsx, opendocument, ods, libreoffice, spreadsheet]
related: [sheets/get-started, sheets/export-spreadsheet]
order: 110
updated: 2026-12-28
---

Bring an Excel workbook (`.xlsx`) or an OpenDocument spreadsheet (`.ods`), the format of LibreOffice, into Sheets. Import it into a spreadsheet you have open, or convert the file in Drive into a new spreadsheet.

## Import into an open spreadsheet

1. Open the spreadsheet and choose **File → Import…**.
2. Pick the file from your Drive and click **Select**, or click **Upload from device** to pick one from your computer.
3. Choose how the workbook comes in, then click **Import**:
   - **Insert as new sheets** adds its sheets after the ones the spreadsheet has.
   - **Replace spreadsheet** replaces the whole spreadsheet with the workbook.

Before it replaces, Eigen saves a version of the spreadsheet, so you can get the old content back from **File → Version history**. See [See and restore previous versions of a file](/support/drive/file-versions).

When you insert, a sheet whose name is already taken gets a number, so **Budget** comes in as **Budget (2)**.

## Convert a file in Drive

1. Open [Drive](/drive) and find the `.xlsx` or `.ods` file.
2. Right-click the file (or open its **⋮** menu) and choose **Convert to sheet**.

Drive creates a new spreadsheet in the same folder and opens it in Sheets. If something didn't come across or won't update, a message counts it first; click **Open** to go to the spreadsheet. The original file stays in place.

## What comes across

Every sheet comes across with its values, formulas, and formatting, including conditional formatting, data validation, frozen rows, hidden sheets, and [charts](/support/sheets/add-a-chart). Most formulas calculate again when you edit a cell they read.

Some results stay as the file saved them and no longer update, such as the cells a formula fills beyond its first, a formula that reads another workbook, a total of one cell over several sheets, or a search in an `.ods` file that matches part of a cell. Check those before you rely on them.

A cropped picture stays cropped, and the cut-off part is hidden, not removed. See [Crop an image](/support/sheets/images-in-a-spreadsheet#crop-an-image).

Fonts become Eigen's own: Calibri or Arial shows in Inter, Times New Roman in Source Serif 4, and Courier New in JetBrains Mono.

After an import into an open spreadsheet, a message counts the results that won't update and what didn't come across, such as a chart Eigen can't draw. Comments don't come across either, and the message doesn't count them. Keep the original file in Drive if you need any of those.

To import a password-protected file, open it in Excel or LibreOffice, remove the password, and save it first.
