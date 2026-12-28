---
title: Sheets
description: Spreadsheets with formulas and charts, and Excel and OpenDocument files, edited together on your own server.
---

eigen|sheets⟩ is the [spreadsheet app](/support/sheets/get-started) in Eigen. You type a formula, the totals update, and everyone with the sheet open sees it happen. It is also [the fastest spreadsheet app online](#the-fastest-sheets-app-online), as our own benchmarks show.

::: video src="/data/about/media/sheets-hero" caption="A formula typed, the totals update, and undo takes it back."
:::

## Working together

Several people can [edit the same sheet](/support/sheets/get-started) at the same time. Their changes merge as they type, so nobody overwrites anyone.

The festival has one budget. Bram keeps it, and Anouk has it open too. She clicks the Security line, and Bram sees which cell she is in. She types a new amount, and it is on his screen too.

You [share a sheet](/support/sheets/share-and-comment) with people, a team or a link, and you can leave a comment on a cell without touching its value.

::: video src="/data/about/media/sheets-collab-pair" caption="Two people in one budget. Anouk changes Security on the right; Bram sees it arrive on the left."
:::

## Formulas and Excel files

[Formulas](/support/sheets/formulas) work as you know them from Excel. Bram turns the Security line into guards times hours times rate, `=14*40*16`, and the total costs and the margin follow.

[Conditional formatting](/support/sheets/conditional-formatting) and [data validation](/support/sheets/data-validation) keep a sheet readable when many people fill it in. In the budget every amount has a bar as long as it is big, and the margin turns red below zero. The status of a line comes from a list: confirmed, pending or paid.

You can [bring your `.xlsx` and `.ods` files](/support/sheets/import-excel). An import keeps the values, formulas, formatting, charts and images. The generator hire mailed its quote as an Excel file, and Saar opened it as a sheet in the team drive. When you leave, you [download the sheet](/support/sheets/export-spreadsheet) as Excel, OpenDocument, PDF or a web page.

## Charts

Select a table and [insert a chart](/support/sheets/add-a-chart): column, bar, line, area, pie or a combo of columns, lines and areas. The chart reads its cells, so it changes as soon as a number does. In the budget a column chart of the costs sits beside the table. Bram raises the stage and tech line, and its bar grows.

::: carousel
![A cost changes, and its bar beside the table grows](/data/about/media/sheets-chart)
![A budget table with a column chart of the costs beside it](/data/about/media/sheets-still-budget.webp)
![A pie chart in dark mode](/data/about/media/sheets-still-chart.webp)
:::

## The fastest sheets app online

According to [our own benchmarks](https://github.com/eigen-is/eigen/blob/main/packages/formula/benchmark/README.md), Eigen ships with the fastest spreadsheet app online.

That starts with the formula engine. Instead of pulling in an existing library, we wrote our own from scratch, and four choices make most of the difference:

- **Shared formulas:** The engine stores a formula once for all the cells that share it. Fill a formula down 100,000 rows and it is still a single string, parsed once.
- **Columnar typed arrays:** Cells live in typed arrays, one set per column, so most arithmetic allocates no objects.
- **Column indexes:** Each column keeps an index, so a lookup doesn't scan the column from scratch every time.
- **Dirty-graph tracking:** After an edit, the engine only recalculates the cells that edit actually reaches.

<!-- From here to the closing line, the formula benchmark's readme.ts writes this from its results.json. -->

### Against open source engines

We benchmarked the engine against three open source JavaScript spreadsheet engines: [HyperFormula](https://hyperformula.handsontable.com/) and [Univer](https://univer.ai/), both TypeScript, and [IronCalc](https://www.ironcalc.com/), written in Rust and compiled to WebAssembly. All four ran on Bun, the runtime Eigen's server uses. Eigen was the fastest of the four in every workload.

Each bar shows how many times longer an engine took than Eigen on the same workload, so lower is better. For example, 2,000 exact VLOOKUPs over 100,000 rows took Eigen 24 ms, HyperFormula 14 s, IronCalc 76 s and Univer 177 s (one run). Univer has no bars for T3, T7, T8 and T11: a single run there took over two minutes, so it was timed at a tenth of the size instead.

![Calculation time of HyperFormula, IronCalc and Univer, with Eigen as 1×](/data/about/media/sheets-speed.svg)

<details>
<summary>What T1 to T17 test</summary>

- **T1:** Load and compute 300,000 formulas
- **T2:** Edit a cell with 3 dependents
- **T3:** Edit a cell read by 100,000 formulas
- **T4:** Load a chain of 100,000 formulas
- **T5:** Edit the start of a chain of 100,000
- **T6:** 200 sums of 90,000 cells each
- **T7:** Running total down 20,000 rows
- **T8:** Exact VLOOKUP, 2,000 over 100,000 rows
- **T9:** Approximate VLOOKUP, 2,000 over 100,000 rows
- **T10:** Exact MATCH, 2,000 over 100,000 rows
- **T11:** Approximate MATCH, 2,000 over 100,000 rows
- **T12:** Exact XLOOKUP, 2,000 over 100,000 rows
- **T13:** SUMIFS, 200 over 100,000 rows
- **T14:** COUNTIFS, 200 over 100,000 rows
- **T15:** Text functions on 100,000 rows
- **T16:** Insert a row near the top
- **T17:** Memory after loading 300,000 formulas

</details>

### Keeping the UI out of the way

A fast engine isn't enough if the UI freezes while it calculates. In Eigen the engine runs in a web worker, off the main thread that paints the grid. The grid draws from its own copy of the cells, so scrolling never waits on a recalculation. What you type appears at once, and the formulas that depend on it follow a moment later.

### Against Google Sheets, Excel and self-hosted suites

Open source engines are one thing, but the real baseline is Google Sheets and Excel, and for teams that host their own office, OnlyOffice and Collabora Online. We timed [the full apps](https://github.com/eigen-is/eigen/blob/main/packages/formula/benchmark/README.md#the-whole-app-against-google-sheets-excel-for-the-web-onlyoffice-and-collabora-online) on the same files, in Chrome, on the same machine. Eigen was as fast as or faster than all four in every row.

With the app already in the browser's cache, Eigen opens a workbook in 279 ms, where the others take 905 ms to 2.0 s. Eigen recalculates a paste of 10,000 rows of ten numbers in 266 ms, where the others take 357 ms to 2.9 s. Collabora Online scrolls as smoothly as Eigen, but it shows mostly empty cells while it scrolls.

| Measure | Eigen | Google Sheets | Excel for the web | OnlyOffice | Collabora Online |
|---|---:|---:|---:|---:|---:|
| Open (ms) | **279** | 905 | 2,028 | 1,566 | 1,096 |
| Scroll, average frame (ms) | **8.4** | 25.7 | 27.9 | **8.8** | **8.4** |
| Scroll, longest frame (ms) | **20** | 179 | 143 | 46 | **20** |
| Scroll, frames showing values | **100%** | **100%** | 73% | **100%** | 52% |
| Keystroke (ms) | **24** | **27** | **24** | 59 | 50 |
| Type and recalc (ms) | **64** | 2,299 | 163 | 302 | 229 |
| Fill (ms) | **51** | 121 | 267 | 1,265 | 1,052 |
| Row insert (ms) | **51** | 70 | 505 | 627 | 166 |
| Paste and recalc (ms) | **266** | 2,945 | 1,272 | 1,782 | 357 |

Each figure is the average over the test files, except the longest frame, which is the longest in any run. Times less than a frame apart (8.3 ms at 120 Hz) count as equal, and so do average frames less than 1 ms apart. The best figure in each row is in bold, and so is every figure equal to it. The [benchmark README](https://github.com/eigen-is/eigen/blob/main/packages/formula/benchmark/README.md#the-whole-app-against-google-sheets-excel-for-the-web-onlyoffice-and-collabora-online) says how each row is measured.

<!-- End of what readme.ts writes. -->
