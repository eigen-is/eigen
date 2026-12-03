---
title: Sheets
description: Spreadsheets with formulas, charts and Excel files, edited together on your own server.
---

eigen|sheets⟩ is the [spreadsheet app](/support/sheets/get-started) in Eigen. You type a formula, the totals update, and everyone with the sheet open sees it happen. It saves as you work, so there is no Save button.

::: video src="/data/about/media/sheets-hero" caption="A formula typed, the totals update, and undo takes it back."
:::

## The fastest sheets app online*

Eigen ships with a fast spreadsheet app. How fast? According to our own benchmarks, the fastest one online.

That starts with the formula engine. Instead of pulling in an existing library, we wrote our own from scratch. A few architectural choices make most of the difference:

- **Shared formulas:** The engine stores a formula once for all the cells that share it. Fill a formula down 100,000 rows and it is still a single string, parsed once.
- **Columnar typed arrays:** Cells live in typed arrays, one set per column, so most arithmetic allocates no objects.
- **Column indexes:** Each column keeps an index for lookups, so a lookup doesn't have to scan the column from scratch every time.
- **Dirty-graph tracking:** After an edit, the engine only recalculates the cells that edit actually reaches.

<!-- From here to the closing line, the formula benchmark's readme.ts writes this from its results.json. -->

### Against open source engines

We benchmarked the engine against three open source JavaScript spreadsheet engines: [HyperFormula](https://hyperformula.handsontable.com/) and [Univer](https://univer.ai/) (both TypeScript), and [IronCalc](https://www.ironcalc.com/) (written in Rust and compiled to WebAssembly).

In the chart, each bar shows how many times slower an engine was than Eigen for the same workload. Lower is better. For example, 2,000 exact VLOOKUP calls over 100,000 rows took Eigen 24 ms. HyperFormula took 14 s, IronCalc 72 s and Univer 172 s for a single run. Univer has no bars for T3, T7, T8 and T11 because a full run took over two minutes, so we had to benchmark it at a tenth of the size.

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

A fast engine isn't enough if the UI blocks while it calculates. In the editor, the engine runs inside a web worker, off the main thread that paints the grid. The grid renders from its own copy of the cell data, so scrolling never waits on a recalculation. What you type appears immediately, and any dependent formulas update a moment later.

### Against Google Sheets, Excel and self-hosted suites

Open source engines are one thing, but the real baseline is Google Sheets and Microsoft Excel, and for a team that hosts its own office, OnlyOffice and Collabora Online. We timed [the full apps](https://github.com/eigen-is/eigen/blob/main/packages/formula/benchmark/README.md#the-whole-app-against-google-sheets-excel-for-the-web-onlyoffice-and-collabora-online) against each other on the same files, in Chrome on the same machine.

Opening a workbook with 125,000 formulas takes 334 ms in Eigen, 456 ms in Google Sheets, 7.9 s in Excel for the web, 2.3 s in OnlyOffice and 1.3 s in Collabora Online. Pasting 10,000 rows of ten numbers and recalculating takes 251 ms in Eigen, 1,064 ms in Google Sheets, around 2.2 s in Excel, 1,997 ms in OnlyOffice and 262 ms in Collabora.

| Measure | Eigen | Google Sheets | Excel for the web | OnlyOffice | Collabora Online |
|---|---|---|---|---|---|
| Open (ms) | 289 | 440 | 5,472 | 1,780 | 1,221 |
| Scroll, average frame (ms) | 8.3 | 8.4 | not measurable | 10.5 | 8.3 |
| Scroll, longest frame (ms) | 13 | 26 | not measurable | 34 | 12 |
| Type (ms) | 54 | 134 | at most 283 | 315 | 126 |
| Fill (ms) | 39 | 70 | at most 221 | 1,425 | 1,229 |
| Row insert (ms) | 39 | 46 | 303–499 | 642 | 178 |
| Paste and recalc (ms) | 251 | 1,064 | 2,081–2,309 | 1,997 | 262 |

Open is averaged across the test files. Scroll covers every run of both files. The full breakdown and methodology are in the benchmark README. Caveats: Google Sheets still beat Eigen on plain100k (Open, cold). Collabora Online still beat Eigen on smolskulls by Mark Knol (Scroll) and plain100k (Scroll). Collabora Online's frames are short because it shows the tiles its server has drawn so far, often before the cells have values.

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
