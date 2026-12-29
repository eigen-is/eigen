# How fast and how right is Eigen's spreadsheet?

This folder benchmarks {{ours}}, Eigen's formula engine (`@workspace/formula`), and the Sheets app built on it. It answers four questions:

1. **Is the engine fast?** We timed it against three open source formula engines that run in JavaScript: [HyperFormula](https://hyperformula.handsontable.com/) and [Univer](https://univer.ai/), both written in TypeScript, and [IronCalc](https://www.ironcalc.com/), written in Rust and run as WebAssembly. Univer is a whole office toolkit, and its formula engine is one part of it.
2. **Is the whole app fast?** We timed the Sheets app in Chrome against Google Sheets, Excel for the web, and the two office suites teams most often host themselves, OnlyOffice and Collabora Online.
3. **Does the engine give Excel's answers?**
4. **How many of Excel's functions does it have?**

We left out [formulajs](https://formulajs.info). It is a library of functions, not an engine: it reads no formula text, holds no cells and recalculates nothing.

## Summary

{{summary-speed}}

{{summary-app}}

{{summary-correctness}}

{{summary-coverage}} That is where {{ours}} is furthest behind; [Where the others are better](#where-the-others-are-better) has the rest.

## Speed of the engine

![Relative calculation time of HyperFormula, IronCalc and Univer, with ours as 1×](speed.svg)

Each bar is an engine's median time on one workload divided by ours. Lower is better: a bar below the 1× line would mean that engine was faster than us. Each gridline is 16 times the one below it. {{chart-gaps}}

Each workload is a workbook built in code, so anyone can run it again with only the repo. T17 compares memory, not time.

{{workloads}}

### All the times

A cell shows the fastest and the median round in milliseconds, as `fastest / median`, with the number of rounds when there were fewer. The ratio after an engine is its median divided by ours: 5× means it took five times as long.

- **too slow:** one run took more than two minutes, so the workload comes back at a tenth of the size, for that engine and ours only, at the bottom of the table.
- **not supported:** the engine cannot run the workload.
- **wrong values:** its values were not ours.
- **failed:** its process stopped with an error.

{{setup-bun}}

{{speed-bun}}

<details>
<summary>Where the time goes</summary>

Each cell shows the median time of the load or the edit call on its own, then of the whole run. The rest is the engine's recalculation. HyperFormula computes while it loads, so its step is nearly all of it. For IronCalc the step is putting the cells in across the WebAssembly boundary, and the rest is its `evaluate`.

{{steps-bun}}

</details>

### How it was timed

- **Runtime.** Every run is on Bun, the runtime Eigen's server computes workbooks on when it imports, exports, previews and searches them. In the app, the engine runs in the browser; the whole-app section below times that.
- **What the clock covers.** A workload without an edit times the load: the engine gets the cells and computes every formula. HyperFormula computes while it loads, so for every engine the time is the load and the first computation together. A workload with an edit loads with the clock stopped, then times the edit and the recalculation.
- **Rounds.** Each engine runs each workload in a fresh process, one process at a time. In a process it runs the workload up to three times, each on a fresh engine, and the fastest run counts, so the first run warms up the runtime. Every round starts each engine again, in a changing order, so a busy moment of the machine hits all engines alike. An engine whose first run takes longer than {{long-seconds}} seconds gets at most {{long-rounds}} rounds, since such runs move only a few percent.
- **A quiet machine.** Before each run the benchmark waits for a low load, and it takes a run again when the load rose during it.
- **Right values only.** A time counts only when a sample of cells matches ours at 10 significant digits. We used 10 because HyperFormula rounds its numbers to 10 digits by default.
- **Loading the others.** IronCalc gets every cell through `setUserInput` with its automatic evaluation paused, then computes the workbook with one `evaluate` call. Univer gets the workbook as one snapshot. It computes on its own schedule, so its time includes the wait for its signal that the results are in (`onCalculationResultApplied`).

### Why it is fast

[FORMULA.md](../../../docs/FORMULA.md) describes each of these choices.

- A formula is stored relative to its own cell, so a column of 100,000 `=A1*2`, `=A2*2` and so on is one text, parsed once.
- A column is a few typed arrays, so most arithmetic allocates no objects. This shows in the memory row.
- A column keeps the rows that hold each value, so an exact lookup does not scan it again.
- After an edit, the engine computes only the formulas the edit reaches. It tracks them per block of one shape, not per cell, so marking 100,000 formulas is cheap.

## The whole app against Google Sheets, Excel for the web, OnlyOffice and Collabora Online

The tables above time the engine alone. Here we timed the whole Sheets app as a person uses it: opening a file, scrolling, typing, filling, inserting a row and pasting. `app.ts` drives all five apps with one script, in one Chrome, on one machine.

{{app-summing}} The figures per file, with every run, are in `results.json`. Lower is better, apart from frames showing values.

{{app-table}}

{{app-losses}}

Two of the smooth scrolls hide empty cells. Collabora Online shows the tiles its server has drawn so far, so most of its frames down plain100k showed no values in the cells. Excel for the web drew about half of its frames down plain100k with empty cells. OnlyOffice moves a fixed step per wheel event, so its scroll covered less of the distance than the others'.

### Setup

Eigen ran on the same machine as the browser, and so did OnlyOffice and Collabora Online, each from a pinned Docker image. Google Sheets and Excel for the web ran on their own servers across the internet. That favours the local apps most where a row waits on the network, as an open does.

{{app-setup}}

{{app-versions}}

### The files

Each app opened the file its own way: Eigen converted it on upload, Google Sheets made a Google Sheet from the upload (smolskulls apart, as its entry says), Excel for the web opened the uploaded file in OneDrive, and OnlyOffice and Collabora Online opened the file itself, which `app.ts` serves to them. None of them computes a formula on open. Eigen computed the workbook when it was uploaded, and the others show the values the file holds, as a copy of plain100k with wrong values in it showed.

{{app-files}}

`python3 gen.py plain100k.xlsx` writes plain100k again, the same every time.

<details>
<summary>How each row was timed</summary>

{{app-how}}

</details>

## Correctness

We recorded the answers by hand in Excel for the web in November 2026, in the formula engine's oracle files. `excel-rows.jsonl` holds {{correctness-rows}} of them: the formula, the cells it reads and Excel's answer. Rows Excel refused are not in it, and neither are rows with a function such as `NOW()` or `RAND()`, which gives a new value every time. {{correctness-unjudged}} more rows gave an array that Excel did not show in full, so we left them out.

Each row runs in a fresh engine, with the formula in cell U21 of a sheet that holds the cells it reads. Numbers must be equal at 15 significant digits, and texts, true or false values and errors exactly. An array answer is judged by its size and each of its values. A row is:

- **equal** when the engine gave Excel's answer;
- **differs** when it gave another, including where {{ours}} differs from Excel on purpose, as with dates in January and February 1900 ([FUNCTIONS.md](../FUNCTIONS.md) lists those);
- **not supported** when the engine answered `#NAME?` (an unknown function), `#ERROR!` (a formula it cannot read) or `#N/IMPL!` (IronCalc's answer for a function it has not built) where Excel did not;
- **crashed** when the engine threw an error or took more than 20 seconds.

The rows favour {{ours}}: they were written to test the functions it has, and few call a function only another engine has. They were also chosen to find edge cases, so a share here is about hard cases, not a typical workbook. The last column leaves out "not supported" and "crashed", so it shows how often an engine agrees with Excel when it does answer.

{{correctness-totals}}

The share of equal answers per family of functions:

{{correctness-families}}

<details>
<summary>Rows that took more than 20 seconds, counted as crashed</summary>

{{hung}}

</details>

The engine's tests carry answers recorded in real Excel, never decided from memory. Numbers compare and round at Excel's 15 digits, so `0.1+0.2` equals `0.3`. Every function checks its arguments through one wrapper, in Excel's order, so errors come in the same order everywhere.

## Coverage

Excel has {{excel-functions}} functions, by the list {{ours}} keeps (`EXCEL_2007_FUNCTIONS` and `EXCEL_FUTURE_FUNCTIONS`). For each engine we counted the names it registers that are on that list: `FUNCTIONS` for {{ours}}, `HyperFormula.getRegisteredFunctionNames('enGB')` and Univer's `ALL_IMPLEMENTED_FUNCTIONS`. IronCalc has no such list, so we typed each name into a cell as `=NAME()` and counted it unless it answered `#NAME?` or `#N/IMPL!`; its names outside Excel's list are therefore not known. Other names are ones Excel does not have, such as Google Sheets functions or older spellings.

{{coverage-functions}}

Per engine, how many of Excel's functions it has that we lack, and the other way round:

{{coverage-gaps}}

Most of what we lack are statistical distributions, engineering and complex-number functions, financial functions such as `PMT`, `NPV` and `IRR`, the database functions such as `DSUM`, and dynamic-array functions such as `SORT`, `UNIQUE` and `SEQUENCE`. The engineering and complex-number functions, the bond and coupon functions and the rarer distributions are not planned; the others are. A formula from Excel that uses a function we lack shows `#NAME?`.

Language features, each tested with a probe formula, with the answer in brackets:

{{coverage-features}}

## Where the others are better

Every other engine has many more of Excel's functions. IronCalc and Univer have nearly all of them, and HyperFormula most.

HyperFormula, IronCalc and Univer spill an array answer into the cells below it. {{ours}} keeps only the first value.

IronCalc and Univer have `LET` and `LAMBDA`; {{ours}} and HyperFormula have neither. Univer also reads a 3-D reference across sheets, which no other engine here does.

{{losses}}

IronCalc is a whole spreadsheet engine in one small WebAssembly file with no dependencies, so the same engine runs in Rust, in a browser and on a server. Its API also has undo and redo, styles, defined names, conditional formats, and a stream of changes for working together on a workbook. But it computes the whole workbook on every `evaluate`, so a small edit in a large workbook costs about a full recalculation.

Univer is a whole office toolkit: sheets, documents and slides, with a screen to show them, collaboration, a worker or a server for computing, and custom functions that can wait for an answer from elsewhere. Its formula engine is one part of that, and the slowest here at these sizes.

HyperFormula has undo and redo, named expressions, custom functions, translated function names and a clipboard API. {{ours}} has none of these; its host is meant to give some of them.

## Fairness and limits

- We never read the source code of HyperFormula, IronCalc or Univer. We used their public documentation, READMEs and type declarations, and ran them as black boxes.
- All four engines read the same typed formula text, and our adapter turns it into our stored form inside the timed load.
- HyperFormula runs with the configuration from its guide to compatibility with Excel, plus Excel's grid size, since its default stops at 40,000 rows. The exact configuration is at the end. For the lookup workloads it also gets the setting its performance guide advises for `VLOOKUP` and `MATCH`: {{lookup-config}}.
- HyperFormula loads through `buildFromSheets`, its bulk load. Edits use `setCellContents` and `addRows`, as its documentation shows a single change.
- In the lookup, sum and criteria workloads, HyperFormula's time grows with the number of formulas that name a long range, even when the formula cannot search at all. So most of it goes into setting up the formulas, and we found no setting that changes this. Those workloads have fewer formulas than the others, so a run ends in reasonable time.
- IronCalc runs from `@ironcalc/wasm` as `new Model('Book1', 'en', 'UTC', 'en')`, as its README shows. The WebAssembly file is compiled once per process, before any clock runs. Its native Node binding is not used.
- Without the pause in evaluation, IronCalc computes the workbook after every cell, which takes far too long at these sizes. Its one bulk call, `pasteCsvText`, took about the same time in a trial and keeps a text's leading apostrophe, so we did not use it.
- IronCalc has no call that computes only what an edit reaches. In a trial, an edit with automatic evaluation on took as long as `setUserInput` and then `evaluate`. The edit call itself takes well under a millisecond, so the time goes into `evaluate`, not into the WebAssembly boundary.
- IronCalc gives a value only as the text a cell shows. The adapter sets the number format to 15 significant digits after the timed part and reads the text back, so a number at the edge of rounding can differ from Excel's in the last digit.
- IronCalc's WebAssembly memory never shrinks, so its memory row shows the most its load needed.
- Univer runs from `@univerjs/core`, `@univerjs/engine-formula`, `@univerjs/sheets` and `@univerjs/sheets-formula` with `rxjs`, the smallest set that computes a workbook without a screen. It computes in the same process, its default.
- Univer gets Excel's grid of 1,048,576 rows and 16,384 columns, as HyperFormula does. That makes a fresh workbook clearly slower to set up than its default of 1,000 rows, but the workloads need more rows.
- Univer rounds a cell's value to 12 digits, so the adapter reads `getRawValue`, which has every digit. A spilled value has no raw value, so there it reads the rounded one.
- The speed workloads are synthetic. Real workbooks mix many shapes, functions and sizes.
- The machine is shared with other work. We waited for a low load and recorded it, but times under a millisecond can still move between runs.
- Machine: {{machine}}. Versions: {{versions}}.

HyperFormula's configuration:

```json
{{hyperformula-config}}
```

## How to run it

{{run-dates}} Scripts write every number in this README from `results.json`; `app.ts` writes the whole-app figures there.

```sh
cd packages/formula/benchmark
bun install                  # installs the other engines into this folder only, at the versions in its package.json
bun run.ts --quick           # a first look in a few minutes at reduced sizes; prints its tables, changes no file here

# After a change to the engine: measure ours again, keep the other engines' figures, about five minutes.
bun run.ts --engines ours    # writes results.json
bun ../../../apps/api/src/scripts/benchmark-charts.ts   # draws speed.svg from results.json
bun readme.ts                # writes this README from results.json and notes.md

# After a new version of another engine, and before a release: every engine, about an hour.
bun run.ts                   # then the chart and README steps above

# The whole app in all five apps: needs Docker, a local Eigen, and a Chrome started with --remote-debugging-port=9333
# whose profile is signed in to Google and to Excel for the web. It overwrites the system clipboard.
EIGEN_SESSION=<token> bun app.ts --test <test.xlsx> --smolskulls <smolskulls.xlsx> --shots <folder> --google <ids>
bun app.ts --save <folder>   # writes the figures of every app measured into results.json; then the README step above
```

`bun run.ts --help` lists the options. A quick run divides every count by 10, takes 3 rounds of one run each, and judges every 100th recorded answer. Its ratios can differ from the full ones, since index and setup costs do not grow in a straight line with the size.

A run with `--engines ours` keeps the other engines' figures from `results.json`, with the version and date they came from. It refuses to run when `results.json` comes from another machine or another version of Bun, since a ratio across two machines measures the machines. It warns when another engine's installed version is not the one its figures came from; then run it again with `--engines ours,<engine>`.

`bun rows.ts <oracle folder>` rebuilds `excel-rows.jsonl`, the file of Excel's recorded answers, from the local recording files.
