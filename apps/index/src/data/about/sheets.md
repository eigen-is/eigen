---
title: Sheets
description: Spreadsheets with formulas, charts and Excel files, edited together on your own server.
---

eigen|sheets⟩ is the [spreadsheet app](/support/sheets/get-started) in Eigen. You type a formula, the totals update, and everyone with the sheet open sees it happen. It saves as you work, so there is no Save button.

::: video src="/data/about/media/sheets-hero" caption="A formula typed, the totals update, and undo takes it back."
:::

## The fastest sheets app online*

Eigen ships with the fastest sheets app online. Its formulas run on our own formula engine. We compared that engine with three open source engines that run in JavaScript: HyperFormula, IronCalc and Univer. HyperFormula and Univer are written in TypeScript. IronCalc is written in Rust and runs in the browser as WebAssembly. The chart shows how many times longer each engine took than ours for the same job. Lower is better.

![Calculation time of HyperFormula, IronCalc and Univer, with ours as 1×](/data/about/media/sheets-speed.svg)

<!-- From here to the closing line, the formula benchmark's readme.ts writes this from its results.json. -->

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

The real standard is of course Google Sheets and Microsoft Excel. So we also timed [the whole app](https://github.com/eigen-is/eigen/blob/main/packages/formula/benchmark/README.md#the-whole-app-against-google-sheets-and-excel-for-the-web) against Google Sheets and Excel for the web, on the same files, in one browser on one machine. Eigen ran on that machine and the other two on their own servers, which helps Eigen most when a file opens.

| Measure | Eigen | Google Sheets | Excel for the web |
|---|---|---|---|
| Open, ms | 289 | 440 | 5,472 |
| Scroll, frames per second | 120.1 | 119.9 | not measurable |
| Scroll, longest frame, ms | 12 | 12 | not measurable |
| Type, ms | 54 | 134 | at most 283 |
| Fill, ms | 39 | 70 | at most 221 |
| Row insert, ms | 39 | 46 | 303–499 |
| Paste and recalc, ms | 251 | 1,064 | 2,081–2,309 |

Open and Scroll are averages over the files. The full table is in the benchmark README. There, Google Sheets did better than Eigen on plain100k (Open, cold).

<!-- End of what readme.ts writes. -->

\*[according to our own benchmarks](https://github.com/eigen-is/eigen/blob/main/packages/formula/benchmark/README.md)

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
