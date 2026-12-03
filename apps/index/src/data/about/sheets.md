---
title: Sheets
description: Spreadsheets with formulas, charts and Excel files, edited together on your own server.
---

eigen|sheets⟩ is the [spreadsheet app](/support/sheets/get-started) in Eigen. You type a formula, the totals update, and everyone with the sheet open sees it happen. It saves as you work, so there is no Save button.

::: video src="/data/about/media/sheets-hero" caption="A formula typed, the totals update, and undo takes it back."
:::

## The fastest sheets app online*

Eigen ships with the fastest sheets app online. That starts with its formula engine. We wrote our own.

The engine stores a formula once for all the cells that share it. Fill a formula down 100,000 rows and it is one text, parsed once. Cells live in typed arrays, one set per column, so most arithmetic creates no objects. A column keeps an index for lookups, so a lookup doesn't scan the column again. After an edit, the engine computes only the cells that edit reaches.

<!-- From here to the closing line, the formula benchmark's readme.ts writes this from its results.json. -->

We compared it with three open source engines that run in JavaScript. [HyperFormula](https://hyperformula.handsontable.com/) and [Univer](https://univer.ai/) are written in TypeScript. [IronCalc](https://www.ironcalc.com/) is written in Rust and runs in the browser as WebAssembly. Each bar shows how many times longer an engine took than ours for the same job. Lower is better. 2,000 exact VLOOKUPs over 100,000 rows took us 24 ms. HyperFormula took 14 s, IronCalc 72 s and Univer 172 s for one run. Univer has no bar at T3, T7, T8 and T11: one run there took more than two minutes, so it was timed at a tenth of the size.

![Calculation time of HyperFormula, IronCalc and Univer, with ours as 1×](/data/about/media/sheets-speed.svg)

<details>
<summary>What T1 to T17 are</summary>

- **T1** load and compute 300,000 formulas
- **T2** edit a cell with 3 dependents
- **T3** edit a cell read by 100,000 formulas
- **T4** load a chain of 100,000 formulas
- **T5** edit the start of a chain of 100,000
- **T6** 200 sums of 90,000 cells each
- **T7** running total down 20,000 rows
- **T8** exact VLOOKUP, 2,000 over 100,000 rows
- **T9** approximate VLOOKUP, 2,000 over 100,000 rows
- **T10** exact MATCH, 2,000 over 100,000 rows
- **T11** approximate MATCH, 2,000 over 100,000 rows
- **T12** exact XLOOKUP, 2,000 over 100,000 rows
- **T13** SUMIFS, 200 over 100,000 rows
- **T14** COUNTIFS, 200 over 100,000 rows
- **T15** text functions on 100,000 rows
- **T16** insert a row near the top
- **T17** memory after loading 300,000 formulas

</details>

A fast engine is not enough. In the editor the engine runs in a web worker, off the thread that paints the grid. The grid paints from its own copy of the cells, so scrolling never waits for a recalculation. What you type shows at once, and the formulas it changes follow a moment later.

The real standard is of course Google Sheets and Microsoft Excel. So we timed [the whole app](https://github.com/eigen-is/eigen/blob/main/packages/formula/benchmark/README.md#the-whole-app-against-google-sheets-and-excel-for-the-web) against Google Sheets and Excel for the web, on the same files, in one Chrome on one machine. A workbook with 125,000 formulas opens in 334 ms in Eigen, 456 ms in Google Sheets and 7.9 s in Excel. Pasting 10,000 rows of ten numbers and recalculating takes Eigen 251 ms, Google Sheets 1,064 ms and Excel about 2.2 s.

| Measure | Eigen | Google Sheets | Excel for the web |
|---|---|---|---|
| Open, ms | 289 | 440 | 5,472 |
| Scroll, average frame, ms | 8.3 | 8.4 | not measurable |
| Scroll, longest frame, ms | 13 | 26 | not measurable |
| Type, ms | 54 | 134 | at most 283 |
| Fill, ms | 39 | 70 | at most 221 |
| Row insert, ms | 39 | 46 | 303–499 |
| Paste and recalc, ms | 251 | 1,064 | 2,081–2,309 |

Open is the average over the files. Scroll is over every run of both files. The full table is in the benchmark README. There, Google Sheets did better than Eigen on plain100k (Open, cold).

<!-- End of what readme.ts writes. -->

\*[According to our own benchmarks.](https://github.com/eigen-is/eigen/blob/main/packages/formula/benchmark/README.md)

## Working together

Several people can [edit the same sheet](/support/sheets/get-started) at the same time. Their changes merge as they type, so nobody overwrites anyone.

The festival has one budget. Bram keeps it, and Anouk has it open too. She clicks the Security line, and Bram sees which cell she is in. She types a new amount, and it is on his screen too.

You [share a sheet](/support/sheets/share-and-comment) with people, a team or a link, and you can leave a comment on a cell without touching its value.

::: video src="/data/about/media/sheets-collab-pair" caption="Two people in one budget. Anouk changes Security on the right; Bram sees it arrive on the left."
:::

## Formulas and Excel files

[Formulas](/support/sheets/formulas) work the way you expect: type `=`, pick a function from the autocomplete, click cells to add them. Bram turns the Security line into guards times hours times rate, `=14*40*16`, and the total costs and the margin follow.

[Conditional formatting](/support/sheets/conditional-formatting) and [data validation](/support/sheets/data-validation) keep a sheet readable when many people fill it in. In the budget every amount has a bar as long as it is big, and the margin turns red below zero. The status of a line comes from a list: confirmed, pending or paid.

You can [bring your `.xlsx` files](/support/sheets/import-excel). An import keeps the values, formulas, formatting, charts and images. The generator hire mailed its quote as an Excel file, and Saar opened it as a sheet in the team drive. When you leave, you [download the sheet](/support/sheets/export-spreadsheet) as Excel, PDF or a web page.

## Charts

Select a table and [insert a chart](/support/sheets/add-a-chart): column, bar, line or pie. The chart reads its cells, so it changes as soon as a number does. In the budget a column chart of the costs sits beside the table. Bram raises the stage and tech line, and its bar grows.

::: carousel
![A cost changes, and its bar beside the table grows](/data/about/media/sheets-chart)
![A budget table with a column chart of the costs beside it](/data/about/media/sheets-still-budget.webp)
![A pie chart in dark mode](/data/about/media/sheets-still-chart.webp)
:::
