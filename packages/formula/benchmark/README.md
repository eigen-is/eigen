# eigen|formula⟩ compared with HyperFormula, IronCalc and Univer

We benchmarked eigen|formula⟩, Eigen's formula engine (`@workspace/formula`), against three open source formula engines that run in JavaScript: [HyperFormula](https://hyperformula.handsontable.com/), [IronCalc](https://www.ironcalc.com/) and [Univer](https://univer.ai/). HyperFormula and Univer are written in TypeScript. IronCalc is written in Rust and runs as WebAssembly, which runs at close to native speed, though each call into it has a small cost. Univer is a whole office toolkit, and its formula engine is one part of it.

We wanted to know three things, in this order. Is it fast? Does it give Excel's answers? How many of Excel's functions does it have? A last section times the whole Sheets app in a browser against Google Sheets, Excel for the web, and two office suites a team hosts itself, OnlyOffice and Collabora Online.

We left out [formulajs](https://formulajs.info). It is a library of functions, not an engine: it reads no formula text, holds no cells and recalculates nothing.

The numbers come from one run on 2026-12-02. Scripts write every number in this README from `results.json`. We timed the whole-app figures of Eigen, Google Sheets and Excel for the web by hand and typed them into that file; `office.ts` times OnlyOffice's and Collabora Online's and writes them there.

## How to run it

```sh
cd packages/formula/benchmark
bun install                  # installs the other engines into this folder only, at the versions in its package.json
bun run.ts --quick           # a first look in a few minutes at reduced sizes; prints its tables, changes no file here

# After a change to the engine: measure ours again, keep the other engines' figures, about five minutes.
bun run.ts --engines ours    # writes results.json
bun ../../../apps/api/src/scripts/benchmark-charts.ts   # draws speed.svg from results.json
bun readme.ts                # writes this README from results.json and notes.md

# After a new version of another engine, and before a release: every engine, overnight.
bun run.ts                   # about two hours; then the chart and README steps above

# The whole app in OnlyOffice and Collabora Online: needs Docker and Chrome, and opens Chrome windows on the display.
bun office.ts --test <test.xlsx> --smolskulls <smolskulls.xlsx> --shots <folder>   # on a Mac, about half an hour; then the README step above
```

`bun run.ts --help` lists the options. A quick run divides every count by 10, takes 3 rounds of one run each on Bun only, and judges every 100th recorded answer. Its ratios can differ from the full ones, since index and setup costs do not grow in a straight line with the size.

A run with `--engines ours` keeps the other engines' figures from `results.json`, with the version and date they came from. It refuses to run when `results.json` comes from another machine or another version of Bun or Node, since a ratio across two machines measures the machines. It warns when another engine's installed version is not the one its figures came from; then run it again with `--engines ours,<engine>`.

`bun rows.ts <oracle folder>` rebuilds `excel-rows.jsonl`, the file of Excel's recorded answers, from the local recording files.

## The results

eigen|formula⟩ was faster than the other three in every workload each of them ran, on Bun and Node. On Bun, HyperFormula took 3.0× to 937× as long, IronCalc 2.9× to 3,497× and Univer 13× to 52,905×. On Node, HyperFormula took 2.4× to 1,344× as long, IronCalc 2.4× to 4,225× and Univer 14× to 78,611×.

Of 17,584 answers recorded in Excel, eigen|formula⟩ gave Excel's answer on 92.0%, HyperFormula on 55.4%, IronCalc on 74.3% and Univer on 82.6%.

Of Excel's 524 functions, eigen|formula⟩ has 231, HyperFormula 384, IronCalc 492 and Univer 495. That is where eigen|formula⟩ is furthest behind.

![Relative calculation time of HyperFormula, IronCalc and Univer, with ours as 1×](speed.svg)

Each bar is an engine's median time on one workload divided by ours, in the run on Bun. Lower is better; a bar below the 1× line would mean that engine was faster than us. Each gridline is 16 times the one below it. Univer has no bar at T3, T7, T8 and T11. One of its runs there took more than two minutes, so we ran it again at a tenth of the size, in a row of its own in the tables below.

Each workload is a workbook built in code, so anyone can run it again with only the repo. T17 compares memory, not time.

- T1, load and compute 300,000 formulas. 100,000 rows, each with two numbers and three formulas (arithmetic, IF, ROUND), loaded and computed.
- T2, edit a cell with 3 dependents. In that workbook, one number in row 50,001 changes, and the three formulas on its row recompute.
- T3, edit a cell read by 100,000 formulas. Cell A1 is read by 100,000 formulas (=B1*$A$1+1 and so on); A1 changes and every formula recomputes. This is a full recalculation.
- T4, load a chain of 100,000 formulas. A1 is 1 and each cell below adds 1 to the cell above it (=A1+1, =A2+1, ...), 100,000 cells deep.
- T5, edit the start of a chain of 100,000. In that chain, A1 changes, so all 100,000 cells below it recompute in order.
- T6, 200 sums of 90,000 cells each. 200 formulas =SUM(A1:A90000), =SUM(A2:A90001) and so on, over 100,000 numbers.
- T7, running total down 20,000 rows. Each of 20,000 rows sums everything above it and itself: =SUM($A$1:A1), =SUM($A$1:A2) and so on.
- T8, exact VLOOKUP, 2,000 over 100,000 rows. 2,000 formulas =VLOOKUP(E1,$A$1:$B$100000,2,FALSE) over 100,000 keys in no order.
- T9, approximate VLOOKUP, 2,000 over 100,000 rows. 2,000 formulas =VLOOKUP(E1,$A$1:$B$100000,2,TRUE) over 100,000 sorted keys; each key falls between two.
- T10, exact MATCH, 2,000 over 100,000 rows. 2,000 formulas =MATCH(E1,$A$1:$A$100000,0) over 100,000 keys in no order.
- T11, approximate MATCH, 2,000 over 100,000 rows. 2,000 formulas =MATCH(E1,$A$1:$A$100000,1) over 100,000 sorted keys.
- T12, exact XLOOKUP, 2,000 over 100,000 rows. 2,000 formulas =XLOOKUP(E1,$A$1:$A$100000,$B$1:$B$100000) over 100,000 keys in no order.
- T13, SUMIFS, 200 over 100,000 rows. 200 formulas =SUMIFS($A$1:$A$100000,$B$1:$B$100000,E1,$C$1:$C$100000,F1), each with its own pair of criteria such as "k3" and ">37".
- T14, COUNTIFS, 200 over 100,000 rows. 200 formulas =COUNTIFS($B$1:$B$100000,E1,$C$1:$C$100000,F1) on the same data.
- T15, text functions on 100,000 rows. 100,000 formulas =UPPER(LEFT(A1,6))&"-"&LEN(TRIM(A1))&"-"&SUBSTITUTE(A1,"a","o") over short texts.
- T16, insert a row near the top. In the workbook of 300,000 formulas, one row is inserted above row 2, so every formula below it moves and its references change.
- T17, memory after loading 300,000 formulas. The memory the engine holds after the load and first compute of that workbook, in MB.

## Speed

Every engine runs each workload in a fresh process, one process at a time. In a process it runs the workload up to three times, each on a fresh engine, and the fastest run counts, so the first run warms up the runtime. There are several rounds, and each starts every engine again in a changing order, so a busy moment of the machine hits all engines alike. An engine whose first run takes longer than 5 seconds gets at most 2 rounds, since such runs move only a few percent. Before each run the benchmark waits for a low load on the machine, and it takes a run again when the load rose during it.

A workload without an edit times the load: the engine gets the cells and computes every formula. HyperFormula computes while it loads, so for every engine the time is the load and the first computation together. A workload with an edit loads with the clock stopped, then times the edit and the recalculation.

A time counts only when the values are right: a sample of cells must match ours at 10 significant digits. We used 10 because HyperFormula rounds its numbers to 10 digits by default.

IronCalc gets every cell through `setUserInput` with its automatic evaluation paused, and then computes the workbook with one `evaluate` call. Univer gets the workbook as one snapshot. It computes on its own schedule, so the time includes the wait for its signal that the results are in (`onCalculationResultApplied`).

A table cell shows the fastest and the median round in milliseconds, as `fastest / median`, with the number of rounds when it had fewer. The ratio after an engine is its median divided by ours: 5× means it took five times as long. "too slow" means one run took more than two minutes, so the workload comes back at a tenth of the size for that engine and ours only. "not supported" means the engine cannot run the workload, "wrong values" that its values were not ours, and "failed" that its process stopped with an error.

### On Bun

Bun 1.4.5, 5 rounds, at most 3 runs per process. The run took 3,372 seconds. The load averages over 1, 5 and 15 minutes were 2.82 3.22 3.99 at the start and 2.23 3.02 3.34 at the end. The 1-minute load was at most 5.84 after a kept run, and 1 run was taken again because the machine got busy.

| workload | eigen\|formula⟩ | HyperFormula | ratio | IronCalc | ratio | Univer | ratio |
|---|---|---|---|---|---|---|---|
| load and compute 300,000 formulas | 301.5 / 311.4 | 1,629 / 1,670 | 5.4× | 2,577 / 2,594 | 8.3× | 9,919 / 10,105 (2 rounds) | 32× |
| edit a cell with 3 dependents | 0.06 / 0.07 | 0.22 / 0.25 | 3.4× | 253.7 / 256.0 | 3,497× | 3,850 / 3,873 | 52,905× |
| edit a cell read by 100,000 formulas | 11.1 / 11.5 | 149.3 / 162.6 | 14× | 51.1 / 51.8 | 4.5× | too slow: one run took 274 s |  |
| load a chain of 100,000 formulas | 49.7 / 51.5 | 279.9 / 291.0 | 5.7× | 393.5 / 401.5 | 7.8× | 3,133 / 3,183 | 62× |
| edit the start of a chain of 100,000 | 11.7 / 11.8 | 139.6 / 142.6 | 12× | 33.3 / 34.2 | 2.9× | 3,103 / 3,149 | 268× |
| 200 sums of 90,000 cells each | 37.1 / 37.5 | 2,965 / 2,981 | 79× | 704.8 / 716.1 | 19× | 4,976 / 5,163 (2 rounds) | 138× |
| running total down 20,000 rows | 16.9 / 17.3 | 117.7 / 127.3 | 7.3× | 3,667 / 3,682 | 212× | too slow: one run took 146 s |  |
| exact VLOOKUP, 2,000 over 100,000 rows | 23.1 / 23.9 | 14,260 / 14,336 (2 rounds) | 599× | 67,826 / 71,826 (2 rounds) | 3,000× | too slow: one run took 172 s |  |
| approximate VLOOKUP, 2,000 over 100,000 rows | 21.9 / 22.9 | 14,095 / 14,323 (2 rounds) | 625× | 12,428 / 13,515 (2 rounds) | 589× | 286.2 / 289.3 | 13× |
| exact MATCH, 2,000 over 100,000 rows | 22.2 / 22.7 | 7,469 / 7,654 (2 rounds) | 337× | 9,686 / 10,163 (2 rounds) | 447× | 1,353 / 1,387 | 61× |
| approximate MATCH, 2,000 over 100,000 rows | 22.1 / 22.6 | 7,600 / 7,664 (2 rounds) | 339× | 9,234 / 9,649 (2 rounds) | 426× | too slow: one run took 279 s |  |
| exact XLOOKUP, 2,000 over 100,000 rows | 22.9 / 23.4 | 21,871 / 21,937 (2 rounds) | 937× | 66,639 / 67,326 (2 rounds) | 2,877× | 82,858 / 83,677 (2 rounds) | 3,576× |
| SUMIFS, 200 over 100,000 rows | 62.5 / 63.4 | 7,068 / 7,079 (2 rounds) | 112× | 2,606 / 2,964 | 47× | 4,974 / 5,109 (2 rounds) | 81× |
| COUNTIFS, 200 over 100,000 rows | 51.9 / 52.4 | 5,754 / 5,926 (2 rounds) | 113× | 4,324 / 4,653 | 89× | 4,456 / 4,516 | 86× |
| text functions on 100,000 rows | 395.4 / 403.9 | 1,192 / 1,225 | 3.0× | 1,886 / 1,898 | 4.7× | 6,300 / 6,365 (2 rounds) | 16× |
| insert a row near the top | 1.41 / 1.64 | 9.64 / 10.4 | 6.3× | 4,841 / 4,890 | 2,984× | 14,960 / 15,069 (2 rounds) | 9,196× |
| memory after loading 300,000 formulas | 9.7 MB | 152.6 MB | 16× | 229.0 MB | 24× | 492.0 MB | 50× |
| edit a cell read by 10,000 formulas, a tenth of the size for Univer | 1.24 / 1.28 | not run |  | not run |  | 1,357 / 1,359 | 1,063× |
| running total down 2,000 rows, a tenth of the size for Univer | 2.38 / 2.46 | not run |  | not run |  | 530.3 / 532.7 | 217× |
| exact VLOOKUP, 200 over 10,000 rows, a tenth of the size for Univer | 4.40 / 4.92 | not run |  | not run |  | 1,739 / 1,739 | 354× |
| approximate MATCH, 200 over 10,000 rows, a tenth of the size for Univer | 4.25 / 4.36 | not run |  | not run |  | 2,896 / 2,905 | 666× |

<details>
<summary>Where the time goes on Bun</summary>

Each cell shows the median time of the load or the edit call on its own, then of the whole run. The rest is the engine's recalculation. HyperFormula computes while it loads, so its step is nearly all of it. For IronCalc the step is putting the cells in across the WebAssembly boundary, and the rest is its `evaluate`.

| workload | eigen\|formula⟩ | HyperFormula | IronCalc | Univer |
|---|---|---|---|---|
| load and compute 300,000 formulas | 264.9 of 311.4 | 1,670 of 1,670 | 2,321 of 2,594 | 247.7 of 10,105 |
| edit a cell with 3 dependents | 0.01 of 0.07 | 0.25 of 0.25 | 0.03 of 256.0 | 2.14 of 3,873 |
| edit a cell read by 100,000 formulas | 0.01 of 11.5 | 162.6 of 162.6 | 0.05 of 51.8 | too slow |
| load a chain of 100,000 formulas | 44.5 of 51.5 | 291.0 of 291.0 | 360.4 of 401.5 | 165.0 of 3,183 |
| edit the start of a chain of 100,000 | 0.02 of 11.8 | 142.6 of 142.6 | 0.16 of 34.2 | 0.45 of 3,149 |
| 200 sums of 90,000 cells each | 11.6 of 37.5 | 2,981 of 2,981 | 144.5 of 716.1 | 92.4 of 5,163 |
| running total down 20,000 rows | 12.8 of 17.3 | 127.3 of 127.3 | 97.6 of 3,682 | too slow |
| exact VLOOKUP, 2,000 over 100,000 rows | 17.3 of 23.9 | 14,336 of 14,336 | 324.4 of 71,826 | too slow |
| approximate VLOOKUP, 2,000 over 100,000 rows | 20.4 of 22.9 | 14,323 of 14,323 | 314.1 of 13,515 | 104.7 of 289.3 |
| exact MATCH, 2,000 over 100,000 rows | 17.1 of 22.7 | 7,654 of 7,654 | 303.8 of 10,163 | 124.8 of 1,387 |
| approximate MATCH, 2,000 over 100,000 rows | 20.2 of 22.6 | 7,664 of 7,664 | 298.1 of 9,649 | too slow |
| exact XLOOKUP, 2,000 over 100,000 rows | 17.0 of 23.4 | 21,937 of 21,937 | 313.7 of 67,326 | 128.4 of 83,677 |
| SUMIFS, 200 over 100,000 rows | 30.8 of 63.4 | 7,079 of 7,079 | 443.5 of 2,964 | 124.9 of 5,109 |
| COUNTIFS, 200 over 100,000 rows | 28.7 of 52.4 | 5,926 of 5,926 | 431.0 of 4,653 | 123.6 of 4,516 |
| text functions on 100,000 rows | 269.4 of 403.9 | 1,225 of 1,225 | 1,709 of 1,898 | 191.1 of 6,365 |
| insert a row near the top | 0.93 of 1.64 | 10.4 of 10.4 | 4,633 of 4,890 | 3,957 of 15,069 |
| edit a cell read by 10,000 formulas, a tenth of the size for Univer | 0.00 of 1.28 | not run | not run | 2.11 of 1,359 |
| running total down 2,000 rows, a tenth of the size for Univer | 1.45 of 2.46 | not run | not run | 29.2 of 532.7 |
| exact VLOOKUP, 200 over 10,000 rows, a tenth of the size for Univer | 3.95 of 4.92 | not run | not run | 33.8 of 1,739 |
| approximate MATCH, 200 over 10,000 rows, a tenth of the size for Univer | 3.72 of 4.36 | not run | not run | 34.5 of 2,905 |

</details>

### On Node

Node v24.15.0, 5 rounds, at most 3 runs per process. The run took 3,814 seconds. The load averages over 1, 5 and 15 minutes were 2.23 3.02 3.34 at the start and 2.82 2.82 2.77 at the end. The 1-minute load was at most 4.19 after a kept run, and 0 runs were taken again because the machine got busy.

| workload | eigen\|formula⟩ | HyperFormula | ratio | IronCalc | ratio | Univer | ratio |
|---|---|---|---|---|---|---|---|
| load and compute 300,000 formulas | 424.6 / 431.5 | 2,417 / 2,425 | 5.6× | 8,811 / 8,949 (2 rounds) | 21× | 17,043 / 17,056 (2 rounds) | 40× |
| edit a cell with 3 dependents | 0.08 / 0.09 | 0.20 / 0.21 | 2.4× | 323.3 / 325.1 | 3,784× | 6,729 / 6,754 (2 rounds) | 78,611× |
| edit a cell read by 100,000 formulas | 15.1 / 15.1 | 125.6 / 125.6 | 8.3× | 60.5 / 61.1 | 4.0× | too slow: one run took 342 s |  |
| load a chain of 100,000 formulas | 61.4 / 61.6 | 366.3 / 369.2 | 6.0× | 489.7 / 493.1 | 8.0× | 4,879 / 4,887 | 79× |
| edit the start of a chain of 100,000 | 16.9 / 17.1 | 89.3 / 90.7 | 5.3× | 41.0 / 41.5 | 2.4× | 4,735 / 4,751 | 277× |
| 200 sums of 90,000 cells each | 43.0 / 44.1 | 2,842 / 2,998 | 68× | 868.0 / 872.1 | 20× | 13,626 / 13,787 (2 rounds) | 312× |
| running total down 20,000 rows | 25.3 / 25.5 | 175.4 / 176.2 | 6.9× | 5,746 / 5,754 (2 rounds) | 226× | failed |  |
| exact VLOOKUP, 2,000 over 100,000 rows | 28.8 / 29.0 | 17,362 / 17,728 (2 rounds) | 612× | 92,267 / 92,835 (2 rounds) | 3,204× | too slow: one run took 175 s |  |
| approximate VLOOKUP, 2,000 over 100,000 rows | 23.0 / 28.3 | 17,302 / 17,340 (2 rounds) | 613× | 15,873 / 15,892 (2 rounds) | 562× | 381.4 / 386.2 | 14× |
| exact MATCH, 2,000 over 100,000 rows | 27.6 / 27.8 | 10,270 / 11,198 (2 rounds) | 403× | 16,260 / 17,026 (2 rounds) | 613× | 1,450 / 1,460 | 53× |
| approximate MATCH, 2,000 over 100,000 rows | 22.6 / 28.5 | 8,712 / 9,724 (2 rounds) | 341× | 15,865 / 16,482 (2 rounds) | 577× | too slow: one run took 284 s |  |
| exact XLOOKUP, 2,000 over 100,000 rows | 28.8 / 30.1 | 40,289 / 40,397 (2 rounds) | 1,344× | 91,974 / 92,380 (2 rounds) | 3,074× | 79,670 / 79,778 (2 rounds) | 2,654× |
| SUMIFS, 200 over 100,000 rows | 80.1 / 80.9 | 12,900 / 13,121 (2 rounds) | 162× | 3,055 / 3,107 | 38× | 9,364 / 9,368 (2 rounds) | 116× |
| COUNTIFS, 200 over 100,000 rows | 73.1 / 75.1 | 10,031 / 10,189 (2 rounds) | 136× | 6,310 / 6,467 (2 rounds) | 86× | 9,188 / 9,205 (2 rounds) | 123× |
| text functions on 100,000 rows | 573.8 / 574.9 | 2,295 / 2,321 | 4.0× | 3,846 / 3,864 | 6.7× | 12,680 / 12,693 (2 rounds) | 22× |
| insert a row near the top | 1.43 / 1.50 | 16.0 / 16.1 | 11× | 6,343 / 6,356 (2 rounds) | 4,225× | 38,990 / 40,079 (2 rounds) | 26,642× |
| memory after loading 300,000 formulas | 9.2 MB | 221.5 MB | 24× | 227.6 MB | 25× | 514.4 MB | 56× |
| edit a cell read by 10,000 formulas, a tenth of the size for Univer | 1.51 / 1.52 | not run |  | not run |  | 2,565 / 2,573 | 1,688× |
| exact VLOOKUP, 200 over 10,000 rows, a tenth of the size for Univer | 7.06 / 8.60 | not run |  | not run |  | 1,822 / 1,833 | 213× |
| approximate MATCH, 200 over 10,000 rows, a tenth of the size for Univer | 7.14 / 7.19 | not run |  | not run |  | 3,057 / 3,059 | 426× |

### Why it is fast

[FORMULA.md](../../../docs/FORMULA.md) describes each of these choices.

- A formula is stored relative to its own cell, so a column of 100,000 `=A1*2`, `=A2*2` and so on is one text, parsed once.
- A column is a few typed arrays, so most arithmetic allocates no objects. This shows in the memory row.
- A column keeps the rows that hold each value, so an exact lookup does not scan it again.
- After an edit, the engine computes only the formulas the edit reaches. It tracks them per block of one shape, not per cell, so marking 100,000 formulas is cheap.

## The whole app against Google Sheets, Excel for the web, OnlyOffice and Collabora Online

The tables above time the engine alone. Here we timed the whole Sheets app as a person uses it: opening a file, scrolling, typing, filling, inserting a row and pasting. We did it by hand, in one Chrome on one machine, in Eigen, Google Sheets and Excel for the web. `office.ts` does the same with a script in OnlyOffice Docs and Collabora Online, the office suites a team most often hosts itself.

Eigen ran on the same machine as the browser. Google Sheets and Excel for the web ran on their own servers across the internet. That favours Eigen most where a row waits on the network, as an open does. OnlyOffice and Collabora Online ran on the same machine as Eigen, each from a pinned Docker image, so no row of theirs waits on the internet.

Measured on 2026-12-02 with Eigen at commit c281e8ee0b, in Chrome 158.0.8127.38 on an Apple M1 Pro with 10 cores and 32 GB, macOS (Darwin 27.2.0 arm64), on a display at 120 Hz and a device pixel ratio of 2. The 1-minute load average stayed between 2.5 and 4 during the browser runs, and between 1.6 and 4.9 during Eigen's other timed rows. Eigen's six open rows were measured later, on a quiet machine: the 1-minute load was 2.9 when the cold opens began, 2.2 when they ended and 3.3 when the warm opens ended, and a first pass that began at 5.8 was thrown away. Eigen ran as a production build of the Sheets app (`vite build`, served by `vite preview`) against the API in development mode. Its six open rows, cold and warm, were measured on commit 8154b3370e, with timing marks added to the build and no probe; every other row of this block comes from c281e8ee0b.

OnlyOffice Docs 10.0.0-169 and Collabora Online 26.04.6.2 were timed on 2026-12-03 by `office.ts`, in Chrome 158.0.8127.91 on the same machine.

We opened each file in all five: in Eigen converted on upload, in Google Sheets as a Google Sheet made from the upload, in Excel for the web as the uploaded file in OneDrive, and in OnlyOffice and Collabora Online as the file itself, which `office.ts` serves to them. None of them computes a formula on open: Eigen computed the workbook when it was uploaded, and the others show the values the file holds, as a copy of plain100k with wrong values in it showed. `python3 gen.py plain100k.xlsx` writes the generated one again, the same every time.

- **test**: a real workbook from Eigen's maintainer, not in the repo, with 209,000 cells, 125,000 of them formulas; its largest sheet holds 78,500 of the formulas. Excel for the web reports it as repaired when it opens it.
- **smolskulls by Mark Knol**: a real pixel-art workbook by Mark Knol, not in the repo: its third sheet fills 585,225 cells, 765 rows by 765 columns, with colour and no values.
- **plain100k**: a generated workbook: 100,000 rows of ten whole numbers in A to J, a column K of `=SUM(A2:J2)` per row and a column L that keeps a running total of K, so the last total reads all 100,000 rows. Google Sheets kept only twelve of its columns on import, so column M was added there by hand for the fill.

A cell shows the median, then every run in brackets. No script can reach Excel for the web's grid, so we timed some of its rows with screenshots. Such a figure is the window between the last screenshot without the change and the first with it, or "at most" when the first one already showed it, with the middle run first. Lower is better, apart from frames per second.

| row | file | unit | Eigen | Google Sheets | Excel for the web | OnlyOffice | Collabora Online |
|---|---|---|---|---|---|---|---|
| Open, cold | test | ms | 334 (325, 333, 334, 337, 344) | 456 (440, 456, 462) | 7,930 (7,575, 7,930, 9,149) | 2,315 (2,290, 2,296, 2,315, 2,328, 2,393) | 1,325 (1,289, 1,323, 1,325, 1,348, 1,464) |
| Open, cold | smolskulls by Mark Knol | ms | 285 (276, 282, 285, 286, 308) | 419 (385, 419, 522) | 1,997 (1,590, 1,997, 10,046) | 1,690 (1,680, 1,688, 1,690, 1,706, 1,710) | 908 (817, 871, 908, 922, 930) |
| Open, cold | plain100k | ms | 442 (430, 439, 442, 443, 451) | 408 (366, 408, 476) | 7,420 (5,173, 9,666) | 1,815 (1,790, 1,808, 1,815, 1,851, 1,876) | 1,671 (1,633, 1,641, 1,671, 1,675, 1,678) |
| Open, warm | test | ms | 207 (195, 204, 207, 212, 215) | 547 (440, 547, 587) | 8,983 (8,326, 8,983, 8,986) | 1,952 (1,925, 1,949, 1,952, 2,005, 2,286) | 1,164 (1,101, 1,122, 1,164, 1,166, 1,206) |
| Open, warm | smolskulls by Mark Knol | ms | 160 (154, 155, 160, 161, 169) | 425 (387, 425, 445) | 1,456 (1,284, 1,456, 2,330) | 1,356 (1,347, 1,353, 1,356, 1,357, 1,749) | 774 (711, 751, 774, 781, 785) |
| Open, warm | plain100k | ms | 305 (300, 303, 305, 315, 316) | 387 (380, 387, 420) | 5,044 (4,634, 5,454) | 1,551 (1,497, 1,536, 1,551, 1,611, 1,943) | 1,481 (1,421, 1,466, 1,481, 1,661, 1,748) |
| Scroll | smolskulls by Mark Knol | frames per second | 120.1 (120.0, 120.1, 120.2) | 119.9 (119.7, 119.9, 120.1) | not measurable | 114.3 (113.8, 114.3, 114.8) | 120 (120, 120, 120) |
| Scroll | smolskulls by Mark Knol | longest frame, ms | 13 (12, 13, 13) | 14 (14, 14, 17) | not measurable | 25 (25, 25, 34) | 9 (9, 9, 12) |
| Scroll | plain100k | frames per second | 120 (120, 120, 120) | 119.9 (117.6, 119.9, 120.0) | not measurable | 81.8 (80.9, 81.8, 82.5) | 120 (120, 120, 120) |
| Scroll | plain100k | longest frame, ms | 10 (10, 10, 10) | 10 (10, 10, 26) | not measurable | 33 (25, 33, 34) | 9 (9, 9, 10) |
| Type | plain100k | ms | 54 (46, 54, 68) | 134 (133, 134, 1,299) | at most 283 (one run) | 315 (315, 315, 324) | 126 (124, 126, 126) |
| Fill | plain100k | ms | 39 (32, 46) | 70 (58, 81) | at most 221 (one run) | 1,425 (1,406, 1,425, 1,443) | 1,229 (1,210, 1,229, 1,233) |
| Row insert | test | ms | 39 (39, 39, 47) | 46 (44, 46, 57) | 303–499 (302–491, 303–499, 302–505) | 642 (632, 642, 659) | 178 (175, 178, 178) |
| Paste and recalc | plain100k | ms | 251 (232, 251, 299) | 1,064 (1,047, 1,064, 1,099) | 2,081–2,309 (1,935–2,116, 2,081–2,309, 850–5,800) | 1,997 (1,979, 1,997, 2,032) | 262 (261, 262, 267) |

Google Sheets beat Eigen in one row: "Open, cold" on plain100k, 408 ms against Eigen's 442 ms. Collabora Online beat Eigen in 2 rows: "Scroll" on smolskulls by Mark Knol, longest frame 9 ms against Eigen's 13 ms and "Scroll" on plain100k, longest frame 9 ms against Eigen's 10 ms. Before its first paint, Eigen's worker reads the whole workbook. Google Sheets paints its first screen from data in the page and loads the rest behind it. Collabora Online's frames are short because it shows the tiles its server has drawn so far: scrolling down plain100k, most of its frames showed no values in the cells.

<details>
<summary>How each row was timed</summary>

- **Open, cold.** From navigation start, coming from another site, to the first grid painted with values.
  - Eigen: Marks inside a build of the same commit with timing marks added time the first painted frame with values, in ms from navigation start, in headless Chrome with a fresh profile and an empty cache for every run, so each run is a first visit. No probe is on the page: a canvas probe would add its late reading and its own work to Eigen's time, while Google and Excel are timed by their own marks at no cost to them. Five runs per file, after one pass that warmed the server.
  - Google Sheets: Google's own user-timing mark `mark_fully_visible`, in ms from navigation start. A canvas probe cannot see Google's first paint: the browser tool injects a script only after the page loaded, and Google's isolation headers keep a script in the opening page out.
  - Excel for the web: The page's own user-timing mark `owlOnBootComplete`, in ms from navigation start: the app has booted with the document. The grid lives in a frame from another origin that no script can reach; screenshots show it painted by then.
  - OnlyOffice: A script in the editor's frame watches a small copy of the grid's canvas every frame from the first one, which costs the editor little, and takes the first frame with at least half the dark or coloured pixels of the settled grid, in ms from navigation start. Headless Chrome with a fresh profile and an empty cache for every run, so each run is a first visit; five runs per file, after one open that warmed the server. The server keeps a document converted under its key once it has opened it, as for a file opened before; a first open, which converts it, took about 3.0 s on plain100k. Its own `onDocumentReady` comes within about 10 ms of the frame the script takes.
  - Collabora Online: A script in the editor's frame watches a small copy of the grid's canvas every frame from the first one, which costs the editor little, and takes the first frame with at least half the dark or coloured pixels of the settled grid, in ms from navigation start. Headless Chrome with a fresh profile and an empty cache for every run, so each run is a first visit; five runs per file, after one open that warmed the server. Each open is a new document on the server, so none joins a copy still open there. Its own `Document_Loaded` message comes about half a second before the grid shows values.
- **Open, warm.** The same, opening the same address again in the same tab.
  - Eigen: The same marks as the cold open, in one headless Chrome profile per file with its cache kept: the file is opened once and not timed, then the tab goes to a blank page and opens the same address again, five times, each time timed from navigation start to the first painted frame with values. No probe is on the page. What differs from the cold open is only the browser's cache, which holds the app's files, as for a person who opens the file again.
  - Google Sheets: as for Open, cold.
  - Excel for the web: as for Open, cold.
  - OnlyOffice and Collabora Online: The same watching, in one headless Chrome per file with its cache kept: the file is opened once and not timed, then the tab goes to a blank page and opens the same address again, five times. What differs from the cold open is only the browser's cache, which holds the editor's files.
- **Scroll.** A page script moves the product's own scroller by a fixed step every animation frame, 120 frames down and then 120 across, and times every frame on the main thread. On smolskulls' third sheet it covers the whole height and then the whole width; on plain100k, 10,000 rows down and about 50 columns across. The display runs at 120 Hz, so 120 frames per second is the most there can be.
  - Eigen: The page script, down and then across.
  - Google Sheets: The page script, down only: Google gave neither file a range to scroll across, and it draws smolskulls' narrow columns as wide blocks.
  - Excel for the web: Not measurable: the grid lives in a frame from another origin, so no script reaches its frames.
  - OnlyOffice: The page script, in the editor's frame, down and then across, with no other script on the page. It sends a wheel step every frame, the older `mousewheel` event, the only one OnlyOffice scrolls on, at a size tried until 120 steps cover the distances above. The cells showed values in every frame.
  - Collabora Online: The page script, in the editor's frame, down and then across, with no other script on the page. It sends a `wheel` step every frame, at a size tried until 120 steps cover the distances above. Collabora draws the tiles its server renders, so a smooth frame can show cells not drawn yet: in a separate run down plain100k, the cells A to J showed no values in 116 of 121 frames.
- **Type.** Type a number into A2 of plain100k, which every running total reads, and press Enter, until the grid shows the new values.
  - Eigen and Google Sheets: A page script hashes the canvas every frame from the key press and takes the last change, in ms from the key press.
  - Excel for the web: Screenshots about every 200 ms after the action, since the grid lives in a frame from another origin that no script on the page can reach. The figure is the window between the last screenshot without the change and the first with it, so it is precise to about 200 ms. The first screenshot after the Enter key, 283 ms after it, already showed the new values.
  - OnlyOffice and Collabora Online: A script in the editor's frame hashes a small copy of the canvas every frame and takes the last change, in ms from the Enter key, as for Eigen and Google Sheets. Each run opens a fresh copy of the workbook in a window on the display, so no run sees another's edit, and the next run starts once the suite has saved the edited copy.
- **Fill.** Select M2:M10001 of plain100k under a formula `=K2*2` in M2 and fill it down with Cmd+D, until the grid settles.
  - Eigen and Google Sheets: as for Type.
  - Excel for the web: Screenshots about every 200 ms after the action, since the grid lives in a frame from another origin that no script on the page can reach. The figure is the window between the last screenshot without the change and the first with it, so it is precise to about 200 ms. One run counts: in the other, the jump to the range through the name box left M2 empty.
  - OnlyOffice: As for Type, from the key that fills down, which in OnlyOffice is Ctrl+D.
  - Collabora Online: As for Type, from Cmd+D.
- **Row insert.** Insert one row near the top of test's largest sheet through the row header's menu, until the grid settles.
  - Eigen and Google Sheets: A page script hashes the canvas every frame from the mousedown on the menu item and takes the last change. Google acts on the mouseup, so a timer started on the click would miss its work.
  - Excel for the web: Screenshots about every 200 ms after the action, since the grid lives in a frame from another origin that no script on the page can reach. The figure is the window between the last screenshot without the change and the first with it, so it is precise to about 200 ms. Excel opened the file read-only until its repair bar's Save and continue.
  - OnlyOffice: As for Type, from the mousedown on "Insert row above" in row 5's header menu.
  - Collabora Online: As for Type, from the mousedown on "Insert Rows Above" in row 5's header menu.
- **Paste and recalc.** Paste 10,000 rows of ten numbers into A2:J10001 of plain100k, until K's row sums and L's running totals show the new values.
  - Eigen and Google Sheets: as for Type.
  - Excel for the web: Screenshots about every 200 ms after the action, since the grid lives in a frame from another origin that no script on the page can reach. The figure is the window between the last screenshot without the change and the first with it, so it is precise to about 200 ms. The first run's screenshots came far apart.
  - OnlyOffice: As for Type, from Cmd+V, with the rows on the clipboard as tab-separated text. With an HTML table beside the text, as a copy from another spreadsheet gives, the same paste took 42 s in a trial.
  - Collabora Online: As for Type, with the rows on the clipboard as tab-separated text. Collabora asks in a dialog how to split pasted text, so the clock starts at the mousedown on its OK.

</details>

## Correctness

We recorded the answers by hand in Excel for the web in November 2026, in the formula engine's oracle files. `excel-rows.jsonl` holds 17,584 of them: the formula, the cells it reads and Excel's answer. Rows Excel refused are not in it, and neither are rows with a function such as `NOW()` or `RAND()`, which gives a new value every time. 4 more rows gave an array that Excel did not show in full, so we left them out.

Each row runs in a fresh engine, with the formula in cell U21 of a sheet that holds the cells it reads. Numbers must be equal at 15 significant digits, and texts, true or false values and errors exactly. An array answer is judged by its size and each of its values.

A row is "equal" when the engine gave Excel's answer, and "differs" when it gave another. It is "not supported" when the engine answered `#NAME?` (an unknown function), `#ERROR!` (a formula it cannot read) or `#N/IMPL!` (IronCalc's answer for a function it has not built) where Excel did not. It "crashed" when the engine threw an error or took more than 20 seconds. Where eigen|formula⟩ differs from Excel on purpose, as with dates in January and February 1900, the row counts as "differs" too. [FUNCTIONS.md](../FUNCTIONS.md) lists those.

The rows favour eigen|formula⟩: they were written to test the functions it has, and few call a function only another engine has. The last column leaves out "not supported" and "crashed", so it shows how often an engine agrees with Excel when it does answer. The rows were also chosen to find edge cases, so a share here is about hard cases, not a typical workbook.

| engine | rows judged | equal | differs | not supported | crashed | equal where it answered |
|---|---|---|---|---|---|---|
| eigen\|formula⟩ | 17,584 | 16,172 (92.0%) | 1,349 (7.7%) | 63 (0.4%) | 0 (0.0%) | 92.3% |
| HyperFormula | 17,584 | 9,743 (55.4%) | 3,515 (20.0%) | 4,138 (23.5%) | 188 (1.1%) | 73.5% |
| IronCalc | 17,584 | 13,068 (74.3%) | 3,215 (18.3%) | 1,285 (7.3%) | 16 (0.1%) | 80.3% |
| Univer | 17,584 | 14,529 (82.6%) | 2,957 (16.8%) | 66 (0.4%) | 32 (0.2%) | 83.1% |

The share of equal answers per family of functions:

| family | eigen\|formula⟩ | HyperFormula | IronCalc | Univer |
|---|---|---|---|---|
| mixed checks | 92.8% of 2,018 | 37.5% of 2,018 | 62.7% of 2,018 | 67.0% of 2,018 |
| date and time | 83.7% of 3,215 | 71.6% of 3,215 | 78.5% of 3,215 | 87.8% of 3,215 |
| logical and information | 95.2% of 2,357 | 62.2% of 2,357 | 81.3% of 2,357 | 83.8% of 2,357 |
| math | 93.4% of 1,540 | 62.9% of 1,540 | 86.6% of 1,540 | 89.0% of 1,540 |
| lookup and reference | 90.6% of 2,382 | 42.1% of 2,382 | 68.1% of 2,382 | 74.4% of 2,382 |
| statistical | 97.8% of 3,201 | 53.6% of 3,201 | 66.2% of 3,201 | 88.3% of 3,201 |
| text | 91.8% of 2,871 | 53.4% of 2,871 | 79.7% of 2,871 | 84.0% of 2,871 |

<details>
<summary>Rows that took more than 20 seconds, counted as crashed</summary>

- HyperFormula: `=WORKDAY(A1:A5,10,G1:G3)`
- HyperFormula: `=WORKDAY(45000,A1:A5,G1:G3)`
- HyperFormula: `=WORKDAY.INTL(A1:A5,10,1,G1:G3)`
- HyperFormula: `=WORKDAY.INTL(45000,A1:A5,1,G1:G3)`
- IronCalc: `=FACT(A1:A5)`
- IronCalc: `=FACT(1E+300)`
- Univer: `=WORKDAY(45000,1E+300)`
- Univer: `=WORKDAY.INTL(45000,1E+300)`
- Univer: `=ROWS(ROW(1:1048576))`
- Univer: `=COLUMNS(COLUMN(1:1048576))`
- Univer: `=ROWS(A1:XFD1048576)`
- Univer: `=COLUMNS(A1:XFD1048576)`
- Univer: `=INDIRECT("A1",FALSE)`
- Univer: `=INDIRECT("A1",0)`
- Univer: `=INDIRECT("A1:")`
- Univer: `=OFFSET(B2,1,1,12.5,1)`
- Univer: `=OFFSET(B2,1,1,2,12.5)`
- Univer: `=OFFSET(B2,1,1,A1:A5,1)`
- Univer: `=OFFSET(B2,1,1,2,A1:A5)`
- Univer: `=OFFSET(B2,0,0,0.5,1)`
- Univer: `=OFFSET(B2,0,0,1,0.5)`
- Univer: `=OFFSET(B2,0,0,-0.5,1)`
- Univer: `=LOOKUP(4,C1:C3,"3")`
- Univer: `=LOOKUP(4,C1:C3,"abc")`
- Univer: `=LOOKUP(4,C1:C3,TRUE)`
- Univer: `=LOOKUP(4,C1:C3,12.5)`
- Univer: `=LOOKUP(4,C1:C3,)`
- Univer: `=LOOKUP(4,C1:C3,{1,0;TRUE,"x"})`
- Univer: `=LOOKUP(4,C1:C3,(A1:A2,C1:C2))`
- Univer: `=LOOKUP(4,B4,NA())`
- Univer: `=LOOKUP(B4,C1:C3,NA())`
- Univer: `=LOOKUP(4,C1:C3,A1:A3+0)`
- Univer: `=LOOKUP(4,C1:C3,5)`
- Univer: `=LOOKUP(4,C1:C3,"a")`
- Univer: `=TEXTJOIN({",",";"},TRUE,"a","b","c","d")`
- Univer: `=TEXTJOIN({",";"-"},TRUE,"a","b","c")`
- Univer: `=TEXTJOIN({",",";"},FALSE,"a","b","c")`
- Univer: `=TEXTJOIN({",";"-"},TRUE,"a","b","c","d","e")`

</details>

The engine's tests carry answers recorded in real Excel, never decided from memory. Numbers compare and round at Excel's 15 digits, so `0.1+0.2` equals `0.3`. Every function checks its arguments through one wrapper, in Excel's order, so errors come in the same order everywhere.

## Coverage

Excel has 524 functions, by the list eigen|formula⟩ keeps (`EXCEL_2007_FUNCTIONS` and `EXCEL_FUTURE_FUNCTIONS`). For each engine we counted the names it registers that are on that list: `FUNCTIONS` for eigen|formula⟩, `HyperFormula.getRegisteredFunctionNames('enGB')` and Univer's `ALL_IMPLEMENTED_FUNCTIONS`. IronCalc has no such list, so we typed each name into a cell as `=NAME()` and counted it unless it answered `#NAME?` or `#N/IMPL!`. That way IronCalc's names outside Excel's list are not known. Other names are ones Excel does not have, such as Google Sheets functions or older spellings.

| engine | Excel's functions it has | share | other names it registers |
|---|---|---|---|
| eigen\|formula⟩ | 231 | 44.1% | 0 |
| HyperFormula | 384 | 73.3% | 39 |
| IronCalc | 492 | 93.9% | not known |
| Univer | 495 | 94.5% | 22 |

Per engine, how many of Excel's functions it has that we lack, and the other way round:

| engine | Excel's functions it has and eigen\|formula⟩ lacks | Excel's functions eigen\|formula⟩ has and it lacks |
|---|---|---|
| HyperFormula | 180 | 27 |
| IronCalc | 262 | 1: `AGGREGATE` |
| Univer | 266 | 2: `INFO`, `ISO.CEILING` |

Most of what we lack are statistical distributions, engineering and complex-number functions, financial functions such as `PMT`, `NPV` and `IRR`, the database functions such as `DSUM`, and dynamic-array functions such as `SORT`, `UNIQUE` and `SEQUENCE`. They are planned. Until then, a formula from Excel that uses one shows `#NAME?`.

Language features, each tested with a probe formula, with the answer in brackets:

| feature | probe | eigen\|formula⟩ | HyperFormula | IronCalc | Univer |
|---|---|---|---|---|---|
| An array answer spills into the cells below | `=A1:A3*2 in C1, read C2` | no (blank) | yes (4) | yes (4) | yes (4) |
| Array arithmetic inside one formula | `=SUM(A1:A3*{1;2;3})` | yes (14) | yes (14) | yes (14) | yes (14) |
| A dynamic-array function (FILTER) | `=SUM(FILTER(A1:A3,A1:A3>1))` | yes (5) | yes (5) | yes (5) | yes (5) |
| Implicit intersection with @ | `=@A1:A3 in row 2` | yes (2) | no (#ERROR!) | yes (2) | yes (2) |
| Structured table reference | `=SUM(Table1[Qty])` | no (#REF!) | no (#ERROR!) | no (#ERROR!) | no (#REF!) |
| LET | `=LET(x,2,x*3)` | no (#NAME?) | no (#NAME?) | yes (6) | yes (6) |
| LAMBDA called in place | `=LAMBDA(x,x+1)(2)` | no (#NAME?) | no (#ERROR!) | yes (3) | yes (3) |
| Whole-column reference | `=SUM(A:A)` | yes (6) | yes (6) | yes (6) | yes (6) |
| Reference to another sheet | `=Sheet2!A1*2` | yes (20) | yes (20) | yes (20) | yes (20) |
| 3-D reference across sheets | `=SUM(Sheet2:Sheet3!A1)` | no (#REF!) | no (#NAME?) | no (#VALUE!) | yes (15) |
| A circular reference is reported as an error | `=B1 in A1, =A1 in B1` | yes (#REF!) | yes (#CYCLE!) | yes (#CIRC!) | no (0) |
| A row insert rewrites the references | `=A1*2 in B5, insert a row above row 1, read B6` | yes (2) | yes (2) | yes (2) | yes (2) |
| A column insert rewrites the references | `=A1*3 in D1, insert a column before A, read E1` | yes (3) | yes (3) | yes (3) | yes (3) |

## Where the others are better

Every other engine has many more of Excel's functions. IronCalc and Univer have nearly all of them, and HyperFormula most.

HyperFormula, IronCalc and Univer spill an array answer into the cells below it. eigen|formula⟩ keeps only the first value.

IronCalc and Univer have `LET` and `LAMBDA`; eigen|formula⟩ and HyperFormula have neither. Univer also reads a 3-D reference across sheets, which no other engine here does.

In speed, none of them was as fast as eigen|formula⟩ in any workload, on Bun and Node.

IronCalc is a whole spreadsheet engine in one small WebAssembly file with no dependencies, so the same engine runs in Rust, in a browser and on a server. Its API also has undo and redo, styles, defined names, conditional formats, and a stream of changes for working together on a workbook. But it computes the whole workbook on every `evaluate`, so a small edit in a large workbook costs about a full recalculation.

Univer is a whole office toolkit: sheets, documents and slides, with a screen to show them, collaboration, a worker or a server for computing, and custom functions that can wait for an answer from elsewhere. Its formula engine is one part of that, and the slowest here at these sizes.

HyperFormula has undo and redo, named expressions, custom functions, translated function names and a clipboard API. eigen|formula⟩ has none of these; its host is meant to give some of them.

## Fairness and limits

- We never read the source code of HyperFormula, IronCalc or Univer. We used their public documentation, READMEs and type declarations, and ran them as black boxes.
- All four engines read the same typed formula text, and our adapter turns it into our stored form inside the timed load.
- HyperFormula runs with the configuration from its guide to compatibility with Excel, plus Excel's grid size, since its default stops at 40,000 rows. The exact configuration is at the end. For the lookup workloads it also gets the setting its performance guide advises for `VLOOKUP` and `MATCH`: `{"useColumnIndex":true}` in T8, T9, T10, T11 and T12.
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
- Machine: Apple M1 Pro, 10 cores, 32 GB, Darwin 27.2.0 arm64. Versions: Bun 1.4.5, Node 24.15.0, HyperFormula 3.5.0, IronCalc 0.9.1, Univer 1.4.0.

HyperFormula's configuration:

```json
{
  "licenseKey": "gpl-v3",
  "dateFormats": [
    "MM/DD/YYYY",
    "MM/DD/YY",
    "YYYY/MM/DD"
  ],
  "timeFormats": [
    "hh:mm",
    "hh:mm:ss.sss"
  ],
  "currencySymbol": [
    "$",
    "USD"
  ],
  "localeLang": "en-US",
  "functionArgSeparator": ",",
  "decimalSeparator": ".",
  "thousandSeparator": "",
  "arrayColumnSeparator": ",",
  "arrayRowSeparator": ";",
  "nullYear": 30,
  "caseSensitive": false,
  "accentSensitive": true,
  "ignorePunctuation": false,
  "useWildcards": true,
  "useRegularExpressions": false,
  "matchWholeCell": true,
  "useArrayArithmetic": true,
  "ignoreWhiteSpace": "any",
  "evaluateNullToZero": true,
  "leapYear1900": true,
  "nullDate": {
    "year": 1899,
    "month": 12,
    "day": 31
  },
  "smartRounding": true,
  "maxRows": 1048576,
  "maxColumns": 16384
}
```
