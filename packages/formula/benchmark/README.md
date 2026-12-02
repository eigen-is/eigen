# eigen|formula⟩ compared with HyperFormula, IronCalc and Univer

This folder compares eigen|formula⟩, Eigen's formula engine (`@workspace/formula`), with three other formula engines that run in JavaScript: [HyperFormula](https://hyperformula.handsontable.com/), [IronCalc](https://www.ironcalc.com/) and [Univer](https://univer.ai/). IronCalc is written in Rust and runs as WebAssembly. Univer is a toolkit for office documents, and its formula engine is one of its parts. It measures three things, in this order of importance: speed, correctness and coverage. A last section times the whole Sheets app in a browser against Google Sheets and Excel for the web. [formulajs](https://formulajs.info) is not compared: it is a library of functions, not an engine, so it reads no formula text, holds no cells and recalculates nothing; it implements 406 of Excel's 524 functions. The numbers below come from one run on 2026-12-02. A script wrote them into `results.json`, a second drew the chart from that file, and a third wrote this README from that file and from `notes.md`, and the whole-app table and the chart on the Sheets About page. Apart from that one count, no number here is typed by hand. The whole-app figures were timed by hand in a browser and written into the `app` block of `results.json`, and they come into this README from there like the rest.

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
```

A run with `--engines ours` measures speed on both runtimes and correctness for eigen|formula⟩ only. It keeps the speed and correctness figures of the other engines from `results.json`, with the version and date they were measured with, works out every ratio again, and this README then says which figures were kept from which run. It refuses to run when `results.json` comes from another machine or another version of Bun or Node, since a ratio across two machines measures the machines. It warns when another engine's installed version is not the one its figures came from: run that engine again with `--engines ours,<engine>`.

`bun run.ts --help` lists the options. A quick run divides every count by 10 (100,000 rows become 10,000), takes 3 rounds of one run each on Bun only, so no run warms the runtime up first, and judges every 100th recorded row. Its numbers are for a first look and are not the ones below; ratios at a tenth of the size can differ from the full ones, since index and setup costs do not grow in a straight line with the size.

`bun rows.ts <oracle folder>` rebuilds `excel-rows.jsonl`, the file of Excel's recorded answers, from the local recording files. It reuses the oracle's own reader in `scripts/oracle-rows.ts`. After a change to the recordings, run `bun rows.ts <oracle folder>`, then the full run and the chart and README steps.

## The results in three lines

- Speed on Bun: eigen|formula⟩ was faster than HyperFormula in 17 of the 17 workloads both ran, where HyperFormula took from 3.0× to 937× of our time. eigen|formula⟩ was faster than IronCalc in 17 of the 17 workloads both ran, where IronCalc took from 2.9× to 3,497× of our time. eigen|formula⟩ was faster than Univer in 17 of the 17 workloads both ran, where Univer took from 13× to 52,905× of our time.
- Correctness: of 17,584 answers recorded in Excel, eigen|formula⟩ gave Excel's answer on 92.0%, HyperFormula on 55.4%, IronCalc on 74.3% and Univer on 82.6%.
- Coverage: of Excel's 524 functions, eigen|formula⟩ has 231, HyperFormula 384, IronCalc 492 and Univer 495.

## Speed at a glance

![Relative calculation time of HyperFormula, IronCalc and Univer, with ours as 1×](speed.svg)

Each bar is an engine's median time on one workload divided by ours, on a log scale: every gridline is 16 times the one below it, starting at 1×, and a bar below the 1× line means that engine was faster than us. Lower is faster. T17 compares memory, not time. The chart and its key show the run on Bun only; the tables below have Node too. Univer has no bar at T3, T7, T8 and T11: one of its runs took more than two minutes at the full size, so it ran again at a tenth of the size, and the key gives its ratio there.

| | workload | eigen\|formula⟩ | HyperFormula | IronCalc | Univer |
|---|---|---:|---:|---:|---:|
| T1 | load and compute 300,000 formulas | 1.0× | 5.4× | 8.3× | 32× |
| T2 | edit a cell with 3 dependents | 1.0× | 3.4× | 3,497× | 52,905× |
| T3 | edit a cell read by 100,000 formulas | 1.0× | 14× | 4.5× | 1,063× at 1/10 size |
| T4 | load a chain of 100,000 formulas | 1.0× | 5.7× | 7.8× | 62× |
| T5 | edit the start of a chain of 100,000 | 1.0× | 12× | 2.9× | 268× |
| T6 | 200 sums of 90,000 cells each | 1.0× | 79× | 19× | 138× |
| T7 | running total down 20,000 rows | 1.0× | 7.3× | 212× | 217× at 1/10 size |
| T8 | exact VLOOKUP, 2,000 over 100,000 rows | 1.0× | 599× | 3,000× | 354× at 1/10 size |
| T9 | approximate VLOOKUP, 2,000 over 100,000 rows | 1.0× | 625× | 589× | 13× |
| T10 | exact MATCH, 2,000 over 100,000 rows | 1.0× | 337× | 447× | 61× |
| T11 | approximate MATCH, 2,000 over 100,000 rows | 1.0× | 339× | 426× | 666× at 1/10 size |
| T12 | exact XLOOKUP, 2,000 over 100,000 rows | 1.0× | 937× | 2,877× | 3,576× |
| T13 | SUMIFS, 200 over 100,000 rows | 1.0× | 112× | 47× | 81× |
| T14 | COUNTIFS, 200 over 100,000 rows | 1.0× | 113× | 89× | 86× |
| T15 | text functions on 100,000 rows | 1.0× | 3.0× | 4.7× | 16× |
| T16 | insert a row near the top | 1.0× | 6.3× | 2,984× | 9,196× |
| T17 | memory after loading 300,000 formulas | 1.0× | 16× | 24× | 50× |

## Words used in this README

- A **formula** is a cell's text that starts with `=` and computes a value, such as `=A1*2`.
- A **cell reference** is the name of a cell inside a formula, such as `A1`. A **range** is a block of cells, such as `A1:A100`.
- A **dependency** is a link from a formula to a cell it reads. When `B1` holds `=A1*2`, `B1` depends on `A1`, and `B1` is a **dependent** of `A1`.
- **Recalculation** is computing formulas again after a cell changes. A good engine computes only the dependents of the changed cell.
- A **lookup** searches a column for a value and returns something about the row where it found it, as `VLOOKUP`, `MATCH` and `XLOOKUP` do. An exact lookup wants the same value. An approximate lookup wants the largest value that is not above the key, in sorted data.
- A **volatile function** gives a new value every time it is computed, such as `NOW()` or `RAND()`.
- A formula **spills** when it gives a whole array of values and the values fill the cells below and to the right of it.
- **WebAssembly** is a compact program format that JavaScript runtimes run at close to the speed of native code. A call from JavaScript into it, or a value passed across, has a small cost of its own.

## How to read the tables

Each speed row is one workload. A workload is a workbook built in code, so anyone can run it again with nothing but the repo. A cell shows two times in milliseconds: the fastest round and the median round, as `fastest / median`. A cell with fewer rounds than its table says so, such as "(2 rounds)": from the next full run, a run that takes over five seconds gets at most two rounds. The tables below come from a run that gave every cell five rounds. Lower is better. Each runtime has one table with every engine, and the ratio column after an engine divides its median by ours. A ratio of 5× means the other engine took five times as long as eigen|formula⟩. A ratio below 1× means the other engine was faster. The memory row shows megabytes instead of times, and its ratio works the same way.

"not supported" means the engine cannot run that workload. "wrong values" means the engine ran it, but its values were not the same as ours, so its time does not count. "too slow" means one run of the engine took more than two minutes. Its time is then not taken again in later rounds, and the workload comes back in a row of its own at a tenth of the size, marked "a tenth of the size for" that engine, run only by that engine and eigen|formula⟩. Times at the two sizes are never compared or scaled to each other.

A second table per runtime shows where the time goes. For each engine, it shows the median time of the load (or of the edit) on its own, then the median time of the whole run, as `step of whole`. The rest is the engine's own recalculation call. HyperFormula computes during its load, so for it the step is nearly the whole time. IronCalc computes only when it is asked to, so for it the step is the cost of putting the cells in, across the WebAssembly boundary, and the rest is its computing.

In the correctness tables, a row is one formula that a person typed into Excel for the web, with the answer Excel showed.

## Speed

Every engine runs each workload in a fresh process of its own, and never two processes at the same time. In each process the engine runs the workload up to three times, each time on a fresh engine, and the fastest run counts. The first run warms up the runtime. A process stops repeating after 20 seconds of runs, so a slow engine is timed fewer times in a process. There are several rounds, and each round starts all engines again, in a changing order, so a slower moment of the machine hits every engine alike. An engine whose first run of a workload takes longer than 5 seconds gets at most 2 rounds of it. Such a run moves only a few percent between rounds, and five rounds of the longest ones would take most of a full run. The second round still shows whether the first one was disturbed. Before each run the benchmark waits until the 1-minute load of the machine is low, and a run during which the load rose above that limit is thrown away and taken again. A run longer than a minute is kept, since by then the load mostly shows the run itself.

A workload without an edit measures the load: the engine gets the cells, reads the formulas and computes them all. HyperFormula computes every formula while it loads, so the load and the first full computation cannot be measured apart; the time is the two together for every engine. A workload with an edit loads first without the clock running, then measures the edit and the recalculation after it.

Before a time counts, the run checks the values. Each engine reports the values of a sample of cells after the workload, and they must match ours at 10 significant digits. We use 10 digits because HyperFormula rounds the numbers it gives out to 10 digits by default.

IronCalc gets every cell through its `setUserInput` call, one cell at a time, with its automatic evaluation paused, and then computes the whole workbook with one `evaluate` call. Univer gets the whole workbook as one snapshot, a single object that holds every sheet and cell. It computes its formulas on its own schedule after a change, not inside the call that made the change, so the run waits for its documented signal that the results are in place (`onCalculationResultApplied`), and the time includes that wait.

The workloads:

- **load and compute 300,000 formulas.** 100,000 rows, each with two numbers and three formulas (arithmetic, IF, ROUND), loaded and computed.
- **edit a cell with 3 dependents.** In that workbook, one number in row 50,001 changes, and the three formulas on its row recompute.
- **edit a cell read by 100,000 formulas.** Cell A1 is read by 100,000 formulas (=B1*$A$1+1 and so on); A1 changes and every formula recomputes. This is a full recalculation.
- **load a chain of 100,000 formulas.** A1 is 1 and each cell below adds 1 to the cell above it (=A1+1, =A2+1, ...), 100,000 cells deep.
- **edit the start of a chain of 100,000.** In that chain, A1 changes, so all 100,000 cells below it recompute in order.
- **200 sums of 90,000 cells each.** 200 formulas =SUM(A1:A90000), =SUM(A2:A90001) and so on, over 100,000 numbers.
- **running total down 20,000 rows.** Each of 20,000 rows sums everything above it and itself: =SUM($A$1:A1), =SUM($A$1:A2) and so on.
- **exact VLOOKUP, 2,000 over 100,000 rows.** 2,000 formulas =VLOOKUP(E1,$A$1:$B$100000,2,FALSE) over 100,000 keys in no order.
- **approximate VLOOKUP, 2,000 over 100,000 rows.** 2,000 formulas =VLOOKUP(E1,$A$1:$B$100000,2,TRUE) over 100,000 sorted keys; each key falls between two.
- **exact MATCH, 2,000 over 100,000 rows.** 2,000 formulas =MATCH(E1,$A$1:$A$100000,0) over 100,000 keys in no order.
- **approximate MATCH, 2,000 over 100,000 rows.** 2,000 formulas =MATCH(E1,$A$1:$A$100000,1) over 100,000 sorted keys.
- **exact XLOOKUP, 2,000 over 100,000 rows.** 2,000 formulas =XLOOKUP(E1,$A$1:$A$100000,$B$1:$B$100000) over 100,000 keys in no order.
- **SUMIFS, 200 over 100,000 rows.** 200 formulas =SUMIFS($A$1:$A$100000,$B$1:$B$100000,E1,$C$1:$C$100000,F1), each with its own pair of criteria such as "k3" and ">37".
- **COUNTIFS, 200 over 100,000 rows.** 200 formulas =COUNTIFS($B$1:$B$100000,E1,$C$1:$C$100000,F1) on the same data.
- **text functions on 100,000 rows.** 100,000 formulas =UPPER(LEFT(A1,6))&"-"&LEN(TRIM(A1))&"-"&SUBSTITUTE(A1,"a","o") over short texts.
- **insert a row near the top.** In the workbook of 300,000 formulas, one row is inserted above row 2, so every formula below it moves and its references change.
- **memory after loading 300,000 formulas.** The memory the engine holds after the load and first compute of that workbook, in MB.

### On Bun

Bun 1.4.5: 5 rounds, at most 3 runs in each process. The load averages over 1, 5 and 15 minutes were 2.82 3.22 3.99 when the run started, before it waited for a quiet machine, and 2.23 3.02 3.34 at its end; the highest 1-minute load seen after a kept run was 5.84, and 1 runs were taken again because the machine got busy during them. The run took 3,372 seconds.

| workload | eigen\|formula⟩ | HyperFormula | ratio | IronCalc | ratio | Univer | ratio |
|---|---|---|---|---|---|---|---|
| load and compute 300,000 formulas | 301.5 / 311.4 | 1,629 / 1,670 | 5.4× | 2,577 / 2,594 | 8.3× | 9,919 / 10,105 (2 rounds) | 32× |
| edit a cell with 3 dependents | 0.06 / 0.07 | 0.22 / 0.25 | 3.4× | 253.7 / 256.0 | 3,497× | 3,850 / 3,873 | 52,905× |
| edit a cell read by 100,000 formulas | 11.1 / 11.5 | 149.3 / 162.6 | 14× | 51.1 / 51.8 | 4.5× | too slow: one run took 274 s; see the row at a tenth of the size |  |
| load a chain of 100,000 formulas | 49.7 / 51.5 | 279.9 / 291.0 | 5.7× | 393.5 / 401.5 | 7.8× | 3,133 / 3,183 | 62× |
| edit the start of a chain of 100,000 | 11.7 / 11.8 | 139.6 / 142.6 | 12× | 33.3 / 34.2 | 2.9× | 3,103 / 3,149 | 268× |
| 200 sums of 90,000 cells each | 37.1 / 37.5 | 2,965 / 2,981 | 79× | 704.8 / 716.1 | 19× | 4,976 / 5,163 (2 rounds) | 138× |
| running total down 20,000 rows | 16.9 / 17.3 | 117.7 / 127.3 | 7.3× | 3,667 / 3,682 | 212× | too slow: one run took 146 s; see the row at a tenth of the size |  |
| exact VLOOKUP, 2,000 over 100,000 rows | 23.1 / 23.9 | 14,260 / 14,336 (2 rounds) | 599× | 67,826 / 71,826 (2 rounds) | 3,000× | too slow: one run took 172 s; see the row at a tenth of the size |  |
| approximate VLOOKUP, 2,000 over 100,000 rows | 21.9 / 22.9 | 14,095 / 14,323 (2 rounds) | 625× | 12,428 / 13,515 (2 rounds) | 589× | 286.2 / 289.3 | 13× |
| exact MATCH, 2,000 over 100,000 rows | 22.2 / 22.7 | 7,469 / 7,654 (2 rounds) | 337× | 9,686 / 10,163 (2 rounds) | 447× | 1,353 / 1,387 | 61× |
| approximate MATCH, 2,000 over 100,000 rows | 22.1 / 22.6 | 7,600 / 7,664 (2 rounds) | 339× | 9,234 / 9,649 (2 rounds) | 426× | too slow: one run took 279 s; see the row at a tenth of the size |  |
| exact XLOOKUP, 2,000 over 100,000 rows | 22.9 / 23.4 | 21,871 / 21,937 (2 rounds) | 937× | 66,639 / 67,326 (2 rounds) | 2,877× | 82,858 / 83,677 (2 rounds) | 3,576× |
| SUMIFS, 200 over 100,000 rows | 62.5 / 63.4 | 7,068 / 7,079 (2 rounds) | 112× | 2,606 / 2,964 | 47× | 4,974 / 5,109 (2 rounds) | 81× |
| COUNTIFS, 200 over 100,000 rows | 51.9 / 52.4 | 5,754 / 5,926 (2 rounds) | 113× | 4,324 / 4,653 | 89× | 4,456 / 4,516 | 86× |
| text functions on 100,000 rows | 395.4 / 403.9 | 1,192 / 1,225 | 3.0× | 1,886 / 1,898 | 4.7× | 6,300 / 6,365 (2 rounds) | 16× |
| insert a row near the top | 1.41 / 1.64 | 9.64 / 10.4 | 6.3× | 4,841 / 4,890 | 2,984× | 14,960 / 15,069 (2 rounds) | 9,196× |
| memory after loading 300,000 formulas | 9.7 MB | 152.6 MB | 16× | 229.0 MB | 24× | 492.0 MB | 50× |
| edit a cell read by 10,000 formulas, a tenth of the size for Univer | 1.24 / 1.28 | not run at this size |  | not run at this size |  | 1,357 / 1,359 | 1,063× |
| running total down 2,000 rows, a tenth of the size for Univer | 2.38 / 2.46 | not run at this size |  | not run at this size |  | 530.3 / 532.7 | 217× |
| exact VLOOKUP, 200 over 10,000 rows, a tenth of the size for Univer | 4.40 / 4.92 | not run at this size |  | not run at this size |  | 1,739 / 1,739 | 354× |
| approximate MATCH, 200 over 10,000 rows, a tenth of the size for Univer | 4.25 / 4.36 | not run at this size |  | not run at this size |  | 2,896 / 2,905 | 666× |

Where the time goes on Bun:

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

### On Node

Node v24.15.0: 5 rounds, at most 3 runs in each process. The load averages over 1, 5 and 15 minutes were 2.23 3.02 3.34 when the run started, before it waited for a quiet machine, and 2.82 2.82 2.77 at its end; the highest 1-minute load seen after a kept run was 4.19, and 0 runs were taken again because the machine got busy during them. The run took 3,814 seconds.

| workload | eigen\|formula⟩ | HyperFormula | ratio | IronCalc | ratio | Univer | ratio |
|---|---|---|---|---|---|---|---|
| load and compute 300,000 formulas | 424.6 / 431.5 | 2,417 / 2,425 | 5.6× | 8,811 / 8,949 (2 rounds) | 21× | 17,043 / 17,056 (2 rounds) | 40× |
| edit a cell with 3 dependents | 0.08 / 0.09 | 0.20 / 0.21 | 2.4× | 323.3 / 325.1 | 3,784× | 6,729 / 6,754 (2 rounds) | 78,611× |
| edit a cell read by 100,000 formulas | 15.1 / 15.1 | 125.6 / 125.6 | 8.3× | 60.5 / 61.1 | 4.0× | too slow: one run took 342 s; see the row at a tenth of the size |  |
| load a chain of 100,000 formulas | 61.4 / 61.6 | 366.3 / 369.2 | 6.0× | 489.7 / 493.1 | 8.0× | 4,879 / 4,887 | 79× |
| edit the start of a chain of 100,000 | 16.9 / 17.1 | 89.3 / 90.7 | 5.3× | 41.0 / 41.5 | 2.4× | 4,735 / 4,751 | 277× |
| 200 sums of 90,000 cells each | 43.0 / 44.1 | 2,842 / 2,998 | 68× | 868.0 / 872.1 | 20× | 13,626 / 13,787 (2 rounds) | 312× |
| running total down 20,000 rows | 25.3 / 25.5 | 175.4 / 176.2 | 6.9× | 5,746 / 5,754 (2 rounds) | 226× | failed: 41: 0x1025febb4 node::Start(int, char**) [/Users/reinder/.nvm/versions/node/v24.15.0/bin/node] 42: 0x1844f0d7c start [/usr/lib/dyld] |  |
| exact VLOOKUP, 2,000 over 100,000 rows | 28.8 / 29.0 | 17,362 / 17,728 (2 rounds) | 612× | 92,267 / 92,835 (2 rounds) | 3,204× | too slow: one run took 175 s; see the row at a tenth of the size |  |
| approximate VLOOKUP, 2,000 over 100,000 rows | 23.0 / 28.3 | 17,302 / 17,340 (2 rounds) | 613× | 15,873 / 15,892 (2 rounds) | 562× | 381.4 / 386.2 | 14× |
| exact MATCH, 2,000 over 100,000 rows | 27.6 / 27.8 | 10,270 / 11,198 (2 rounds) | 403× | 16,260 / 17,026 (2 rounds) | 613× | 1,450 / 1,460 | 53× |
| approximate MATCH, 2,000 over 100,000 rows | 22.6 / 28.5 | 8,712 / 9,724 (2 rounds) | 341× | 15,865 / 16,482 (2 rounds) | 577× | too slow: one run took 284 s; see the row at a tenth of the size |  |
| exact XLOOKUP, 2,000 over 100,000 rows | 28.8 / 30.1 | 40,289 / 40,397 (2 rounds) | 1,344× | 91,974 / 92,380 (2 rounds) | 3,074× | 79,670 / 79,778 (2 rounds) | 2,654× |
| SUMIFS, 200 over 100,000 rows | 80.1 / 80.9 | 12,900 / 13,121 (2 rounds) | 162× | 3,055 / 3,107 | 38× | 9,364 / 9,368 (2 rounds) | 116× |
| COUNTIFS, 200 over 100,000 rows | 73.1 / 75.1 | 10,031 / 10,189 (2 rounds) | 136× | 6,310 / 6,467 (2 rounds) | 86× | 9,188 / 9,205 (2 rounds) | 123× |
| text functions on 100,000 rows | 573.8 / 574.9 | 2,295 / 2,321 | 4.0× | 3,846 / 3,864 | 6.7× | 12,680 / 12,693 (2 rounds) | 22× |
| insert a row near the top | 1.43 / 1.50 | 16.0 / 16.1 | 11× | 6,343 / 6,356 (2 rounds) | 4,225× | 38,990 / 40,079 (2 rounds) | 26,642× |
| memory after loading 300,000 formulas | 9.2 MB | 221.5 MB | 24× | 227.6 MB | 25× | 514.4 MB | 56× |
| edit a cell read by 10,000 formulas, a tenth of the size for Univer | 1.51 / 1.52 | not run at this size |  | not run at this size |  | 2,565 / 2,573 | 1,688× |
| exact VLOOKUP, 200 over 10,000 rows, a tenth of the size for Univer | 7.06 / 8.60 | not run at this size |  | not run at this size |  | 1,822 / 1,833 | 213× |
| approximate MATCH, 200 over 10,000 rows, a tenth of the size for Univer | 7.14 / 7.19 | not run at this size |  | not run at this size |  | 3,057 / 3,059 | 426× |

Where the time goes on Node:

| workload | eigen\|formula⟩ | HyperFormula | IronCalc | Univer |
|---|---|---|---|---|
| load and compute 300,000 formulas | 371.5 of 431.5 | 2,425 of 2,425 | 8,459 of 8,949 | 261.9 of 17,056 |
| edit a cell with 3 dependents | 0.02 of 0.09 | 0.20 of 0.21 | 0.08 of 325.1 | 1.99 of 6,754 |
| edit a cell read by 100,000 formulas | 0.01 of 15.1 | 125.6 of 125.6 | 0.05 of 61.1 | too slow |
| load a chain of 100,000 formulas | 49.0 of 61.6 | 369.2 of 369.2 | 407.7 of 493.1 | 146.4 of 4,887 |
| edit the start of a chain of 100,000 | 0.01 of 17.1 | 90.7 of 90.7 | 0.05 of 41.5 | 0.34 of 4,751 |
| 200 sums of 90,000 cells each | 11.7 of 44.1 | 2,998 of 2,998 | 179.6 of 872.1 | 107.8 of 13,787 |
| running total down 20,000 rows | 17.1 of 25.5 | 176.2 of 176.2 | 115.6 of 5,754 | failed |
| exact VLOOKUP, 2,000 over 100,000 rows | 20.0 of 29.0 | 17,728 of 17,728 | 308.8 of 92,835 | too slow |
| approximate VLOOKUP, 2,000 over 100,000 rows | 25.8 of 28.3 | 17,340 of 17,340 | 303.2 of 15,892 | 113.6 of 386.2 |
| exact MATCH, 2,000 over 100,000 rows | 19.4 of 27.8 | 11,198 of 11,198 | 428.8 of 17,026 | 109.3 of 1,460 |
| approximate MATCH, 2,000 over 100,000 rows | 26.5 of 28.5 | 9,724 of 9,724 | 306.0 of 16,482 | too slow |
| exact XLOOKUP, 2,000 over 100,000 rows | 20.8 of 30.1 | 40,397 of 40,397 | 300.4 of 92,380 | 132.2 of 79,778 |
| SUMIFS, 200 over 100,000 rows | 33.7 of 80.9 | 13,121 of 13,121 | 674.7 of 3,107 | 138.7 of 9,368 |
| COUNTIFS, 200 over 100,000 rows | 34.9 of 75.1 | 10,189 of 10,189 | 704.2 of 6,467 | 141.0 of 9,205 |
| text functions on 100,000 rows | 348.9 of 574.9 | 2,321 of 2,321 | 3,480 of 3,864 | 189.2 of 12,693 |
| insert a row near the top | 0.80 of 1.50 | 16.1 of 16.1 | 6,026 of 6,356 | 22,850 of 40,079 |
| edit a cell read by 10,000 formulas, a tenth of the size for Univer | 0.01 of 1.52 | not run | not run | 0.33 of 2,573 |
| exact VLOOKUP, 200 over 10,000 rows, a tenth of the size for Univer | 6.50 of 8.60 | not run | not run | 45.4 of 1,833 |
| approximate MATCH, 200 over 10,000 rows, a tenth of the size for Univer | 6.21 of 7.19 | not run | not run | 39.8 of 3,059 |

Speed on Node: eigen|formula⟩ was faster than HyperFormula in 17 of the 17 workloads both ran, where HyperFormula took from 2.4× to 1,344× of our time. eigen|formula⟩ was faster than IronCalc in 17 of the 17 workloads both ran, where IronCalc took from 2.4× to 4,225× of our time. eigen|formula⟩ was faster than Univer in 16 of the 16 workloads both ran, where Univer took from 14× to 78,611× of our time.

### Where another engine was as fast or faster

- None: eigen|formula⟩ was faster in every workload that ran in both.

## The whole app against Google Sheets and Excel for the web

The sections above time the formula engine alone. This one times the whole Sheets app as a person uses it: opening a file, scrolling, typing, filling, inserting a row and pasting, in Eigen, Google Sheets and Excel for the web. These rows are browser measurements made by hand, in one Chrome on one machine, not by `run.ts`. No run of `run.ts` changes them; it keeps the `app` block of `results.json` as it is. Each product hides its timing in its own way, so the list under the table says how each product was timed in each row, and how precise that is.

Measured on 2026-12-02 with Eigen at commit c281e8ee0b, in Chrome 158.0.8127.38 on an Apple M1 Pro with 10 cores and 32 GB, macOS (Darwin 27.2.0 arm64), on a display at 120 Hz and a device pixel ratio of 2. The 1-minute load average stayed between 2.5 and 4 during the browser runs, and between 1.6 and 4.9 during Eigen's other timed rows. Eigen's six open rows were measured later, on a quiet machine: the 1-minute load was 2.9 when the cold opens began, 2.2 when they ended and 3.3 when the warm opens ended, and a first pass that began at 5.8 was thrown away. Eigen ran as a production build of the Sheets app (`vite build`, served by `vite preview`) against the API in development mode. Its six open rows, cold and warm, were measured on commit 8154b3370e, with timing marks added to the build and no probe; every other row of this block comes from c281e8ee0b.

Eigen ran on the same machine as the browser, while Google Sheets and Excel for the web ran on their own servers across the internet. That favours Eigen most where a row waits on the network, as an open does.

The files, each opened in all three products: in Eigen converted on upload, in Google Sheets as a Google Sheet made from the upload, and in Excel for the web as the uploaded file in OneDrive.

- **test**: a real workbook from Eigen's maintainer, not in the repo, with 209,000 cells, 125,000 of them formulas; its largest sheet holds 78,500 of the formulas. Excel for the web reports it as repaired when it opens it.
- **smolskulls by Mark Knol**: a real pixel-art workbook by Mark Knol, not in the repo: its third sheet fills 585,225 cells, 765 rows by 765 columns, with colour and no values.
- **plain100k**: a generated workbook: 100,000 rows of ten whole numbers in A to J, a column K of `=SUM(A2:J2)` per row and a column L that keeps a running total of K, so the last total reads all 100,000 rows. Google Sheets kept only twelve of its columns on import, so column M was added there by hand for the fill.

`gen.py` in this folder writes the generated file again, as `python3 gen.py plain100k.xlsx`. Its numbers come from a fixed seed, so every copy is the same.

A cell shows the median, then every run in brackets. A figure read off screenshots shows the window in which the change appeared, from the last screenshot without it to the first with it, or "at most" when the first screenshot after the action showed it already; the middle run comes first. Lower is better, apart from frames per second.

| row | file | unit | Eigen | Google Sheets | Excel for the web |
|---|---|---|---|---|---|
| Open, cold | test | ms | 334 (325, 333, 334, 337, 344) | 456 (440, 456, 462) | 7,930 (7,575, 7,930, 9,149) |
| Open, cold | smolskulls by Mark Knol | ms | 285 (276, 282, 285, 286, 308) | 419 (385, 419, 522) | 1,997 (1,590, 1,997, 10,046) |
| Open, cold | plain100k | ms | 442 (430, 439, 442, 443, 451) | 408 (366, 408, 476) | 7,420 (5,173, 9,666) |
| Open, warm | test | ms | 207 (195, 204, 207, 212, 215) | 547 (440, 547, 587) | 8,983 (8,326, 8,983, 8,986) |
| Open, warm | smolskulls by Mark Knol | ms | 160 (154, 155, 160, 161, 169) | 425 (387, 425, 445) | 1,456 (1,284, 1,456, 2,330) |
| Open, warm | plain100k | ms | 305 (300, 303, 305, 315, 316) | 387 (380, 387, 420) | 5,044 (4,634, 5,454) |
| Scroll | smolskulls by Mark Knol | frames per second | 120.1 (120.0, 120.1, 120.2) | 119.9 (119.7, 119.9, 120.1) | not measurable |
| Scroll | smolskulls by Mark Knol | longest frame, ms | 13 (12, 13, 13) | 14 (14, 14, 17) | not measurable |
| Scroll | plain100k | frames per second | 120 (120, 120, 120) | 119.9 (117.6, 119.9, 120.0) | not measurable |
| Scroll | plain100k | longest frame, ms | 10 (10, 10, 10) | 10 (10, 10, 26) | not measurable |
| Type | plain100k | ms | 54 (46, 54, 68) | 134 (133, 134, 1,299) | at most 283 (one run) |
| Fill | plain100k | ms | 39 (32, 46) | 70 (58, 81) | at most 221 (one run) |
| Row insert | test | ms | 39 (39, 39, 47) | 46 (44, 46, 57) | 303–499 (302–491, 303–499, 302–505) |
| Paste and recalc | plain100k | ms | 251 (232, 251, 299) | 1,064 (1,047, 1,064, 1,099) | 2,081–2,309 (1,935–2,116, 2,081–2,309, 850–5,800) |

Eigen opened slower than Google Sheets in one of the six open rows, the cold open of plain100k, by about 8%. Part of Eigen's time goes into its worker reading the whole workbook before the first paint, a smaller part since a sheet's cells became column runs. Google Sheets paints its first screen from data in the page and loads the rest behind it.

How each row was timed:

- **Open, cold.** From navigation start, coming from another site, to the first grid painted with values.
  - Eigen: Marks inside a build of the same commit with timing marks added time the first painted frame with values, in ms from navigation start, in headless Chrome with a fresh profile and an empty cache for every run, so each run is a first visit. No probe is on the page: a canvas probe would add its late reading and its own work to Eigen's time, while Google and Excel are timed by their own marks at no cost to them. Five runs per file, after one pass that warmed the server.
  - Google Sheets: Google's own user-timing mark `mark_fully_visible`, in ms from navigation start. A canvas probe cannot see Google's first paint: the browser tool injects a script only after the page loaded, and Google's isolation headers keep a script in the opening page out.
  - Excel for the web: The page's own user-timing mark `owlOnBootComplete`, in ms from navigation start: the app has booted with the document. The grid lives in a frame from another origin that no script can reach; screenshots show it painted by then.
- **Open, warm.** The same, opening the same address again in the same tab.
  - Eigen: The same marks as the cold open, in one headless Chrome profile per file with its cache kept: the file is opened once and not timed, then the tab goes to a blank page and opens the same address again, five times, each time timed from navigation start to the first painted frame with values. No probe is on the page. What differs from the cold open is only the browser's cache, which holds the app's files, as for a person who opens the file again.
  - Google Sheets: Google's own user-timing mark `mark_fully_visible`, in ms from navigation start. A canvas probe cannot see Google's first paint: the browser tool injects a script only after the page loaded, and Google's isolation headers keep a script in the opening page out.
  - Excel for the web: The page's own user-timing mark `owlOnBootComplete`, in ms from navigation start: the app has booted with the document. The grid lives in a frame from another origin that no script can reach; screenshots show it painted by then.
- **Scroll.** A page script moves the product's own scroller by a fixed step every animation frame, 120 frames down and then 120 across, and times every frame on the main thread. On smolskulls' third sheet it covers the whole height and then the whole width; on plain100k, 10,000 rows down and about 50 columns across. The display runs at 120 Hz, so 120 frames per second is the most there can be.
  - Eigen: The page script, down and then across.
  - Google Sheets: The page script, down only: Google gave neither file a range to scroll across, and it draws smolskulls' narrow columns as wide blocks.
  - Excel for the web: Not measurable: the grid lives in a frame from another origin, so no script reaches its frames.
- **Type.** Type a number into A2 of plain100k, which every running total reads, and press Enter, until the grid shows the new values.
  - Eigen and Google Sheets: A page script hashes the canvas every frame from the key press and takes the last change, in ms from the key press.
  - Excel for the web: Screenshots about every 200 ms after the action, since the grid lives in a frame from another origin that no script on the page can reach. The figure is the window between the last screenshot without the change and the first with it, so it is precise to about 200 ms. The first screenshot after the Enter key, 283 ms after it, already showed the new values.
- **Fill.** Select M2:M10001 of plain100k under a formula `=K2*2` in M2 and fill it down with Cmd+D, until the grid settles.
  - Eigen and Google Sheets: A page script hashes the canvas every frame from the key press and takes the last change, in ms from the key press.
  - Excel for the web: Screenshots about every 200 ms after the action, since the grid lives in a frame from another origin that no script on the page can reach. The figure is the window between the last screenshot without the change and the first with it, so it is precise to about 200 ms. One run counts: in the other, the jump to the range through the name box left M2 empty.
- **Row insert.** Insert one row near the top of test's largest sheet through the row header's menu, until the grid settles.
  - Eigen and Google Sheets: A page script hashes the canvas every frame from the mousedown on the menu item and takes the last change. Google acts on the mouseup, so a timer started on the click would miss its work.
  - Excel for the web: Screenshots about every 200 ms after the action, since the grid lives in a frame from another origin that no script on the page can reach. The figure is the window between the last screenshot without the change and the first with it, so it is precise to about 200 ms. Excel opened the file read-only until its repair bar's Save and continue.
- **Paste and recalc.** Paste 10,000 rows of ten numbers into A2:J10001 of plain100k, until K's row sums and L's running totals show the new values.
  - Eigen and Google Sheets: A page script hashes the canvas every frame from the key press and takes the last change, in ms from the key press.
  - Excel for the web: Screenshots about every 200 ms after the action, since the grid lives in a frame from another origin that no script on the page can reach. The figure is the window between the last screenshot without the change and the first with it, so it is precise to about 200 ms. The first run's screenshots came far apart.

## Correctness

The answers were recorded by hand in Excel for the web in November 2026, in the family and batch files of the formula engine's oracle. `excel-rows.jsonl` holds 17,584 of them: for each, the formula as it was typed in Excel, the cells it reads, and Excel's answer with its kind. The oracle already left out the rows Excel refused at entry and the rows with volatile functions. 4 more rows gave an array whose values Excel did not show in full, so there is nothing to compare, and they are left out too.

Each row runs in a fresh engine. The formula goes into cell U21 of a sheet that holds the cells it reads. Its value is compared with Excel's by the oracle's own rule: numbers equal at 15 significant digits, and texts, true or false values and errors exactly. An array answer is judged by its size and by each of its values, each read through `INDEX` in a fresh engine.

A row gets one of four verdicts. **equal**: the engine gave Excel's answer. **differs**: it gave another answer. **not supported**: it answered `#NAME?` (an unknown function), `#ERROR!` (a formula it cannot read) or `#N/IMPL!` (IronCalc's answer for a function it knows but has not built) where Excel did not. **crashed**: it threw an error, or it did not answer within 20 seconds.

Our own deliberate differences from Excel count as "differs" for us too. Examples are the dates in January and February 1900 and an empty text in arithmetic. [FUNCTIONS.md](../FUNCTIONS.md) lists every one of them with Excel's answer and ours.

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

Rows that did not answer within 20 seconds, counted as crashed:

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

## Coverage

Excel has 524 functions. The list is the one eigen|formula⟩ keeps of them (`EXCEL_2007_FUNCTIONS` and `EXCEL_FUTURE_FUNCTIONS`). For each engine we count the function names it registers that are on that list. For eigen|formula⟩ that is its function registry `FUNCTIONS`; for HyperFormula, `HyperFormula.getRegisteredFunctionNames('enGB')`; for Univer, its exported list `ALL_IMPLEMENTED_FUNCTIONS`. IronCalc has no list of its functions in its API, so each of Excel's names is typed into an IronCalc cell as `=NAME()`, and the name counts when the answer is anything but `#NAME?` or `#N/IMPL!`. A known function called with no arguments answers an error such as `#ERROR!`, which still counts. This way finds only names on Excel's list, so IronCalc's other names are not known. "Other names" are names Excel does not have, such as Google Sheets functions or older spellings.

| engine | Excel's functions it has | share | other names it registers |
|---|---|---|---|
| eigen\|formula⟩ | 231 | 44.1% | 0 |
| HyperFormula | 384 | 73.3% | 39 |
| IronCalc | 492 | 93.9% | not known |
| Univer | 495 | 94.5% | 22 |

eigen|formula⟩ has fewer functions than every other engine today. Per engine, the number of Excel's functions it has that we lack, and the other way round:

| engine | Excel's functions it has and eigen\|formula⟩ lacks | Excel's functions eigen\|formula⟩ has and it lacks |
|---|---|---|
| HyperFormula | 180 | 27 |
| IronCalc | 262 | 1: `AGGREGATE` |
| Univer | 266 | 2: `INFO`, `ISO.CEILING` |

The functions we lack are mostly statistical distributions, engineering and complex-number functions, financial functions, the database functions (`DSUM` and its kin) and the dynamic-array functions (`FILTER`, `SORT`, `UNIQUE`, `SEQUENCE`). Some are common, such as `PMT`, `NPV`, `IRR` and `NORM.DIST`. They are planned for a later step of the engine. Missing functions matter most when a workbook from Excel uses one: such a formula shows `#NAME?` until the function exists. The correctness table above shows the effect on the recorded rows: a missing function makes a row "not supported".

Language features, each tested by running a probe formula and reading the answer (the answer is in brackets). The same probe runs through every engine's adapter.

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

## Why it is fast

Each point is a design choice described in [FORMULA.md](../../../docs/FORMULA.md) and checked in the code.

- **One parsed tree per formula shape.** A formula is stored relative to its own cell, so `=A1*2` in row 1 and `=A2*2` in row 2 are the same text, and the engine parses it once. A column of 100,000 such formulas is one tree. This helps the load rows. In this benchmark the formulas arrive as typed text, so our adapter still reads each typed text once to turn it into the stored text; a document saved by Eigen holds the stored text already.
- **Typed column storage.** A column is a few typed arrays: one for the kind of value, one for numbers, one for text ids and one for the formula shape. Most arithmetic allocates no objects. This shows in the memory row.
- **A column index for lookups.** For exact lookups and equal criteria, a column keeps, per value, the rows that hold it, built on the first need and reused while the column does not change. This shows in the exact `VLOOKUP`, `MATCH` and `XLOOKUP` rows.
- **Recalculation computes only what a write reaches.** The reverse index knows which formulas read a cell, and a pass computes only those, in the order their reads need. This shows in "edit a cell with 3 dependents", where IronCalc and Univer take far longer.
- **The reverse index has one entry per block of one shape, not one per cell.** A column of 100,000 formulas that read one cell is one entry, so marking what to compute is cheap. This shows in "edit a cell read by 100,000 formulas".
- **Long chains do not overflow the stack.** A pass keeps a budget for nested computing and falls back to a list of cells in progress, so a chain of 100,000 formulas computes without deep recursion. This shows in the two chain rows.
- **References are offsets, so a row insert rewrites few texts.** A formula that moves with its row keeps its text. An insert works out the new text once per stretch of rows with one outcome, not once per cell. This shows in "insert a row near the top".

## Why it is correct

- **Tests are pinned to answers recorded in real Excel.** The function tests carry Excel's recorded answers, and this benchmark replays every recorded row. An answer is never decided from memory.
- **Numbers compare and round at Excel's 15 digits.** Comparisons, sums near zero and rounding functions work on the 15 digits Excel keeps, so `0.1+0.2` equals `0.3`, as in Excel.
- **One coercion rule for operators and arguments.** Turning a text into a number, or a value into true or false, is one function each, used by operators and by function arguments alike, so the two cannot drift apart.
- **One call wrapper for every function.** A function declares each parameter with a word, such as a number, a text or a range of numbers. The wrapper reads, converts and checks every argument before the function body runs, in Excel's order. So the order of errors is the same in every function, and a body cannot forget a check.
- **Law tests compare recalculation with a fresh load.** Generated edits, writes and structural changes must give the same values as loading the final cells from scratch.
- **Text order is the engine's own.** Sorting and comparing text do not use the language settings of the machine, so a lookup finds the same row in every browser and on the server.
- **Deliberate differences are written down.** Where the engine answers differently from Excel on purpose, FUNCTIONS.md says so with both answers, and those rows count as "differs" here.

## Where the others are better

- **Functions.** Every other engine has many more of Excel's functions today. IronCalc and Univer have nearly all of them, and HyperFormula most. This is the largest gap.
- **Spilling and dynamic arrays.** HyperFormula, IronCalc and Univer spill an array answer into the cells below and have `FILTER` and similar functions. eigen|formula⟩ keeps only the first value of an array in the cell.
- **LET and LAMBDA.** IronCalc and Univer have both; eigen|formula⟩ and HyperFormula have neither. Univer also reads a 3-D reference across sheets, which no other engine here does.
- **Growing range sums.** In the running-total workload, where each formula sums a range that grows by one row, HyperFormula is faster than us. Our engine reads every cell of every range again, so its work grows with the square of the rows; HyperFormula's does not. This is a real scaling problem in our engine, and fixing it is planned.
- **Small edits.** When one cell with three dependents changes, HyperFormula is a little faster than us. Both take well under a millisecond, and both compute only the three dependents. The gap is a fixed cost per edit, not one that grows with the workbook.
- **IronCalc** is a whole spreadsheet engine in one small WebAssembly file, with no dependencies, so the same engine runs in Rust, in a browser and on a server. Its API also has undo and redo, styles, defined names, conditional formats, and a stream of changes for working together on one workbook. It computes the whole workbook on every `evaluate`, so a small edit in a large workbook costs about as much as a full recalculation; the speed tables show this in the edit rows.
- **Univer** is a whole office toolkit: sheets, documents and slides, with a screen to show them, collaboration, a worker or a server for computing, and custom functions that can wait for an answer from elsewhere. Its formula engine is one part of a much larger product, and it is the slowest engine here at these sizes; some workloads take it more than two minutes, as the rows at a tenth of the size show.
- **A finished product.** HyperFormula has undo and redo, named expressions, custom functions, translations of function names, and a clipboard API. eigen|formula⟩ has none of these yet; its host is meant to give some of them.

## Fairness and limits of this benchmark

- HyperFormula runs with the configuration from its own guide to compatibility with Microsoft Excel, with Excel's grid size added, since its default stops at 40,000 rows. It is built with `licenseKey: 'gpl-v3'`. The two names `TRUE` and `FALSE` are defined as its guide shows. The exact configuration is below.
- For the lookup workloads, HyperFormula also gets `useColumnIndex: true`, which its performance guide advises for `VLOOKUP` and `MATCH`: {"exact VLOOKUP, 2,000 over 100,000 rows":{"useColumnIndex":true},"approximate VLOOKUP, 2,000 over 100,000 rows":{"useColumnIndex":true},"exact MATCH, 2,000 over 100,000 rows":{"useColumnIndex":true},"approximate MATCH, 2,000 over 100,000 rows":{"useColumnIndex":true},"exact XLOOKUP, 2,000 over 100,000 rows":{"useColumnIndex":true}}. The other workloads use its default.
- HyperFormula loads through `buildFromSheets`, its bulk load, and computes during the load. Edits use `setCellContents` and `addRows`, one call each, which is how its documentation shows a single change.
- HyperFormula's time in the lookup, sum and criteria workloads grows with the number of formulas that name a long range, and we saw the same cost when the formula could not search at all. So most of its time there goes into setting up those formulas, not into searching. We found no setting in its documentation that changes this. So we gave those workloads fewer formulas than the others, as their descriptions say, so that a run ends in reasonable time.
- IronCalc runs from `@ironcalc/wasm`, its WebAssembly build, as `new Model('Book1', 'en', 'UTC', 'en')`: English names and number format, and UTC as its time zone, as its README shows. The WebAssembly file is compiled once per process, before any clock runs. Its own Node binding, `@ironcalc/nodejs`, is a native module and is not used here; the WebAssembly build loads in Bun and Node without a bundler.
- IronCalc's load pauses its automatic evaluation (`pauseEvaluation`) and gives every cell with `setUserInput`, one call per cell, so every cell crosses into WebAssembly on its own. Without the pause it computes the workbook after every cell, which takes far too long for these sizes. Its one bulk call, `pasteCsvText`, takes a whole block as tab-separated text in one call. In a trial it took about the same time as the single calls, so the boundary is not where its time goes, and it keeps the apostrophe that marks a text as part of the text. So the adapter uses `setUserInput`. The table "where the time goes" shows the load and the computing apart.
- IronCalc's recalculation is one `evaluate` call, which computes the whole workbook. Its API has no call that computes only what an edit reaches, and in a trial an edit with automatic evaluation switched back on took the same time as `setUserInput` followed by `evaluate`. The time goes into `evaluate`, not into the WebAssembly boundary: the table "where the time goes" shows the edit call itself well under a millisecond. An edit is `setUserInput`, and a row or column insert is `insertRows` or `insertColumns`, each followed by `evaluate`.
- IronCalc gives a value out only as the text a cell shows. So, after the timed part, the adapter sets the cell's number format to 15 significant digits (`0.00000000000000E+0`, through `updateRangeStyle`) and turns the text back into a number. 15 digits are all IronCalc shows, so a number at the edge of rounding can differ from Excel's in the last digit. A text is typed with a leading apostrophe, as in Excel, and `TRUE` and `FALSE` are typed as words. IronCalc counts rows and columns from 1; the adapter adds 1.
- IronCalc's WebAssembly memory grows and never shrinks. Both runtimes count it in the memory row, so its number there is the largest the load needed.
- Univer runs from `@univerjs/core`, `@univerjs/engine-formula`, `@univerjs/sheets` and `@univerjs/sheets-formula` with `rxjs`, the smallest set that computes a workbook without a screen. Its Node guide installs more packages, such as the render engine, documents and number formats; they are for showing a sheet, not for computing it, so they are not registered. It computes in the same process, the guide's default, not in a worker.
- Each Univer load makes a new `Univer` with the English locale texts of its sheets packages and registers three plugins: the formula engine, sheets and sheet formulas. The workbook goes in as one snapshot through `createWorkbook`, its bulk load, with Excel's grid of 1,048,576 rows and 16,384 columns, as HyperFormula gets. A number is a cell `{v, t: NUMBER}`, a text `{v, t: FORCE_STRING}`, true or false `{v: 1 or 0, t: BOOLEAN}`, and a formula `{f}`. Its default calculation mode computes every formula that has no stored value, which is every formula here. A grid of Excel's size makes a fresh workbook clearly slower to set up than Univer's default grid of 1,000 rows, but the workloads need more rows than that.
- Univer computes after a change on its own schedule. The run waits for `getFormula().onCalculationResultApplied()`, its documented way to wait until the results are in the cells, and that wait is part of the time. Edits use `getRange(row, column).setValue`, and inserts `insertRows` and `insertColumns`.
- Univer's own value of a cell is rounded to 12 digits; `getRawValue` gives every digit, so the adapter reads that. A value an array formula spilled into a cell has no raw value, so for such a cell the adapter reads the rounded one. An error comes out as text, such as `#N/A`, so the adapter reads a formula's text as an error when it is the name of one of Excel's errors.
- Our adapter turns each typed formula into stored text inside the timed load. HyperFormula, IronCalc and Univer also read typed text, so all four parse the same input.
- The speed workloads are synthetic. Real workbooks mix many shapes, functions and sizes. The engine's own bench script, `scripts/bench.ts`, times real workbooks against design gates, but those files are not in the repo.
- The correctness rows were recorded to test the functions eigen|formula⟩ has, so they favour it: nearly every row calls a function we built, and few rows call one that only another engine has. A function an engine lacks makes its row "not supported". The column "equal where it answered" leaves those rows and the crashes out, which is a fairer view of the answers each engine does give.
- The correctness rows were chosen to find edge cases, not to sample real use. A share of equal answers here says how often an engine agrees with Excel on hard cases, not on a typical workbook.
- The machine is shared with other work. We waited for a low load before each round and recorded the load, but small times (under a millisecond) can still move between runs.
- Machine: Apple M1 Pro, 10 cores, 32 GB, Darwin 27.2.0 arm64. Versions: Bun 1.4.5, Node 24.15.0, HyperFormula 3.5.0, IronCalc 0.9.1, Univer 1.4.0.
- We never read the source code of HyperFormula, IronCalc or Univer. We used only their public documentation, READMEs and type declarations, and ran them as black boxes.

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
