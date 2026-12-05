# How fast and how right is Eigen's spreadsheet?

This folder benchmarks eigen|formula⟩, Eigen's formula engine (`@workspace/formula`), and the Sheets app built on it. It answers four questions:

1. **Is the engine fast?** We timed it against three open source formula engines that run in JavaScript: [HyperFormula](https://hyperformula.handsontable.com/) and [Univer](https://univer.ai/), both written in TypeScript, and [IronCalc](https://www.ironcalc.com/), written in Rust and run as WebAssembly. Univer is a whole office toolkit, and its formula engine is one part of it.
2. **Is the whole app fast?** We timed the Sheets app in Chrome against Google Sheets, Excel for the web, and the two office suites teams most often host themselves, OnlyOffice and Collabora Online.
3. **Does the engine give Excel's answers?**
4. **How many of Excel's functions does it have?**

We left out [formulajs](https://formulajs.info). It is a library of functions, not an engine: it reads no formula text, holds no cells and recalculates nothing.

## Summary

eigen|formula⟩ was faster than the other three in every workload each of them ran. HyperFormula took 3.0× to 937× as long, IronCalc 2.9× to 3,497× and Univer 13× to 52,905×.

As a whole app in Chrome, Eigen's Sheets was as fast as or faster than Google Sheets, Excel for the web, OnlyOffice and Collabora Online in every row, with times less than a frame apart counted as equal.

Of 17,584 answers recorded in Excel, eigen|formula⟩ gave Excel's answer on 92.0%, HyperFormula on 55.4%, IronCalc on 74.3% and Univer on 82.6%.

Of Excel's 524 functions, eigen|formula⟩ has 231, HyperFormula 384, IronCalc 492 and Univer 495. That is where eigen|formula⟩ is furthest behind; [Where the others are better](#where-the-others-are-better) has the rest.

## Speed of the engine

![Relative calculation time of HyperFormula, IronCalc and Univer, with ours as 1×](speed.svg)

Each bar is an engine's median time on one workload divided by ours. Lower is better: a bar below the 1× line would mean that engine was faster than us. Each gridline is 16 times the one below it. Univer has no bar at T3, T7, T8 and T11. One of its runs there took more than two minutes, so we ran it again at a tenth of the size, in a row of its own in the tables below.

Each workload is a workbook built in code, so anyone can run it again with only the repo. T17 compares memory, not time.

- **T1: Load and compute 300,000 formulas.** 100,000 rows, each with two numbers and three formulas (arithmetic, IF, ROUND), loaded and computed.
- **T2: Edit a cell with 3 dependents.** In that workbook, one number in row 50,001 changes, and the three formulas on its row recompute.
- **T3: Edit a cell read by 100,000 formulas.** Cell A1 is read by 100,000 formulas (=B1*$A$1+1 and so on); A1 changes and every formula recomputes. This is a full recalculation.
- **T4: Load a chain of 100,000 formulas.** A1 is 1 and each cell below adds 1 to the cell above it (=A1+1, =A2+1, ...), 100,000 cells deep.
- **T5: Edit the start of a chain of 100,000.** In that chain, A1 changes, so all 100,000 cells below it recompute in order.
- **T6: 200 sums of 90,000 cells each.** 200 formulas =SUM(A1:A90000), =SUM(A2:A90001) and so on, over 100,000 numbers.
- **T7: Running total down 20,000 rows.** Each of 20,000 rows sums everything above it and itself: =SUM($A$1:A1), =SUM($A$1:A2) and so on.
- **T8: Exact VLOOKUP, 2,000 over 100,000 rows.** 2,000 formulas =VLOOKUP(E1,$A$1:$B$100000,2,FALSE) over 100,000 keys in no order.
- **T9: Approximate VLOOKUP, 2,000 over 100,000 rows.** 2,000 formulas =VLOOKUP(E1,$A$1:$B$100000,2,TRUE) over 100,000 sorted keys; each key falls between two.
- **T10: Exact MATCH, 2,000 over 100,000 rows.** 2,000 formulas =MATCH(E1,$A$1:$A$100000,0) over 100,000 keys in no order.
- **T11: Approximate MATCH, 2,000 over 100,000 rows.** 2,000 formulas =MATCH(E1,$A$1:$A$100000,1) over 100,000 sorted keys.
- **T12: Exact XLOOKUP, 2,000 over 100,000 rows.** 2,000 formulas =XLOOKUP(E1,$A$1:$A$100000,$B$1:$B$100000) over 100,000 keys in no order.
- **T13: SUMIFS, 200 over 100,000 rows.** 200 formulas =SUMIFS($A$1:$A$100000,$B$1:$B$100000,E1,$C$1:$C$100000,F1), each with its own pair of criteria such as "k3" and ">37".
- **T14: COUNTIFS, 200 over 100,000 rows.** 200 formulas =COUNTIFS($B$1:$B$100000,E1,$C$1:$C$100000,F1) on the same data.
- **T15: Text functions on 100,000 rows.** 100,000 formulas =UPPER(LEFT(A1,6))&"-"&LEN(TRIM(A1))&"-"&SUBSTITUTE(A1,"a","o") over short texts.
- **T16: Insert a row near the top.** In the workbook of 300,000 formulas, one row is inserted above row 2, so every formula below it moves and its references change.
- **T17: Memory after loading 300,000 formulas.** The memory the engine holds after the load and first compute of that workbook, in MB.

### All the times

A cell shows the fastest and the median round in milliseconds, as `fastest / median`, with the number of rounds when there were fewer. The ratio after an engine is its median divided by ours: 5× means it took five times as long.

- **too slow:** one run took more than two minutes, so the workload comes back at a tenth of the size, for that engine and ours only, at the bottom of the table.
- **not supported:** the engine cannot run the workload.
- **wrong values:** its values were not ours.
- **failed:** its process stopped with an error.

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
<summary>Where the time goes</summary>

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

### How it was timed

- **Runtime.** Every run is on Bun, the runtime Eigen's server computes workbooks on when it imports, exports, previews and searches them. In the app, the engine runs in the browser; the whole-app section below times that.
- **What the clock covers.** A workload without an edit times the load: the engine gets the cells and computes every formula. HyperFormula computes while it loads, so for every engine the time is the load and the first computation together. A workload with an edit loads with the clock stopped, then times the edit and the recalculation.
- **Rounds.** Each engine runs each workload in a fresh process, one process at a time. In a process it runs the workload up to three times, each on a fresh engine, and the fastest run counts, so the first run warms up the runtime. Every round starts each engine again, in a changing order, so a busy moment of the machine hits all engines alike. An engine whose first run takes longer than 5 seconds gets at most 2 rounds, since such runs move only a few percent.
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

Open and the scroll's frames showing values are the mean of each file's median. The scroll's average frame is the mean over every run of both files. The scroll's longest frame is the longest frame in every run of both files. The figures per file, with every run, are in `results.json`. Lower is better, apart from frames showing values.

| Measure | Eigen | Google Sheets | Excel for the web | OnlyOffice | Collabora Online |
|---|---:|---:|---:|---:|---:|
| Open (ms) | **277** | 853 | 2,108 | 1,574 | 1,123 |
| Scroll, average frame (ms) | **8.4** | 25.0 | 25.7 | **8.8** | **8.4** |
| Scroll, longest frame (ms) | **16** | 48 | 160 | 46 | **19** |
| Scroll, frames showing values | **100%** | **100%** | 32% | **100%** | 52% |
| Keystroke (ms) | **19** | **20** | **17** | 51 | 41 |
| Type and recalc (ms) | **62** | 2,232 | 189 | 303 | 231 |
| Fill (ms) | **48** | 119 | 270 | 1,286 | 1,050 |
| Row insert (ms) | **47** | 69 | 520 | 626 | 163 |
| Paste and recalc (ms) | **267** | 3,149 | 1,266 | 1,792 | 357 |

Times less than a frame apart (8.3 ms at 120 Hz) count as equal, and so do average frames less than 1 ms apart. Counted so, Eigen did as well or better than all of them in every row.

Two of the smooth scrolls hide empty cells. Collabora Online shows the tiles its server has drawn so far, so most of its frames down plain100k showed no values in the cells. Excel for the web drew most of its frames down plain100k with empty cells too. OnlyOffice moves a fixed step per wheel event, so its scroll covered less of the distance than the others'.

### Setup

Eigen ran on the same machine as the browser, and so did OnlyOffice and Collabora Online, each from a pinned Docker image. Google Sheets and Excel for the web ran on their own servers across the internet. That favours the local apps most where a row waits on the network, as an open does.

Measured on 2026-12-05 with Eigen at commit 2eb0d1cd3b, in Chrome 158.0.8127.108 on an Apple M1 Pro with 10 cores and 32 GB, macOS (Darwin 27.2.0 arm64), on a display at 120 Hz and a device pixel ratio of 2. The runs were made at night, with only the machine's background services and the suites' servers running beside them: every run began at a 1-minute load average under 6. From the start to the end of each app's runs it went from 2.6 to 3.9 for Eigen, 6.7 to 2.7 for Excel, 3.1 to 2.9 for OnlyOffice, 2.9 to 3.6 for Collabora Online, and 3.5 to 4.2 for Google Sheets. The Keystroke row was timed later the same morning, between 11:05 and 11:40, at a 1-minute load of 2.7 to 2.7 for Eigen, 5.1 to 4.4 for Excel, 4.3 to 4.2 for OnlyOffice, 4.3 to 4.5 for Collabora Online and 4.6 to 5.4 for Google Sheets. The Open row was timed the same day between 12:26 and 12:54, at a 1-minute load of 3.4 to 2.9 for Eigen, 3.4 to 4.0 for Excel, 4.0 to 3.9 for OnlyOffice, 4.1 to 3.6 for Collabora Online and 3.7 to 3.8 for Google Sheets. Eigen ran as a production build of the Sheets app (`vite build`, served by `vite preview`) against the API in development mode. Every app was driven by one script in the same Chrome, on a page of 1600 by 1000 CSS pixels at a device pixel ratio of 2: Excel for the web and Google Sheets in a profile signed in to them, the others in a new profile for every run.

OnlyOffice Docs 10.0.0-169 and Collabora Online 26.04.6.2 ran from pinned Docker images on the same machine.

### The files

Each app opened the file its own way: Eigen converted it on upload, Google Sheets made a Google Sheet from the upload (smolskulls apart, as its entry says), Excel for the web opened the uploaded file in OneDrive, and OnlyOffice and Collabora Online opened the file itself, which `app.ts` serves to them. None of them computes a formula on open. Eigen computed the workbook when it was uploaded, and the others show the values the file holds, as a copy of plain100k with wrong values in it showed.

- **test**: a real workbook from Eigen's maintainer, not in the repo, with 209,000 cells, 125,000 of them formulas; its largest sheet holds 78,500 of the formulas. Excel for the web reports it as repaired when it opens it, and opens it read-only until its repair bar's Save and continue.
- **smolskulls by Mark Knol**: a real pixel-art workbook by Mark Knol, not in the repo, with its cells made square: its third sheet fills 585,225 cells, 765 rows by 765 columns of 10 pixels, with colour and no values. Google Sheets' import of an xlsx drops the empty cells past column Z, colour and all, so the workbook was built in Google Sheets by pasting each sheet from Eigen, and the other apps open the xlsx Google Sheets exports from it.
- **plain100k**: a generated workbook: 100,000 rows of ten whole numbers in A to J, a column K of `=SUM(A2:J2)` per row and a column L that keeps a running total of K, so the last total reads all 100,000 rows. L1 shows that last total, so a change to any row is on the first screen only once all of K and L is recalculated. Google Sheets keeps only its twelve columns on import, so empty columns were added after L there, for the fill into M.

`python3 gen.py plain100k.xlsx` writes plain100k again, the same every time.

<details>
<summary>How each row was timed</summary>

- **Open.** Open a workbook as a person opens one in an app they use: with the app already in the browser's cache and another workbook opened just before, from navigation start to the first frame of the grid with values. A script in the frame that draws the grid copies its canvases into a small image every frame from the first one and takes the first frame with at least half the dark or coloured pixels of the settled grid, in ms from navigation start. Each run opens one of the other files first, untimed, then this one in the same tab from a blank page. Five runs per file, after one that warmed the server.
  - Google Sheets: plain100k and test were uploaded to Drive again and saved as Google Sheets; smolskulls is the Sheet it was built as. Gemini's panel and a notice about the file's label, which Google shows on some opens, are closed before an edit or a scroll, so the grid has one size.
  - Excel for the web: Excel reopens a workbook where its last viewer left it, so every file was a new upload to OneDrive.
  - OnlyOffice: The server keeps a document converted under its key once it has opened it, as for a file opened before.
  - Collabora Online: Each open is a new document on the server, so none joins a copy still open there.
- **Scroll.** Real wheel input through Chrome's DevTools protocol, a step every 1/120 s at the middle of the grid, always inside the data, with every frame timed in the frame that draws the grid. On smolskulls' third sheet, 120 steps cover the whole height and then 120 the whole width. On plain100k, 120 steps cover 10,000 rows down; its twelve columns fit on the screen, so it is not scrolled across. The display runs at 120 Hz, so a frame takes at least 8.3 ms. A second pass down counts the frames whose grid has at least half the dark or coloured pixels it had before the scroll: the frames showing values. Wheel steps of a size tried until 120 of them cover the distances above.
  - Excel for the web: Excel draws fewer frames while the second pass counts, so that pass saw only 32 to 54 of them.
  - OnlyOffice: OnlyOffice moves about 48 pixels per wheel step whatever its size, so it got Eigen's steps and covered less: about 330 rows of plain100k and 600 of smolskulls' 765.
  - Collabora Online: Collabora Online shows the tiles its server has drawn so far, so a smooth frame can show cells without their values.
- **Keystroke.** With A2 of plain100k selected, press a digit, until the screen shows it in the cell: the latency that makes typing feel fast or slow. Chrome's screencast of the page sends a frame on every change, on the clock the key press is read from, so a cell editor in the page, in a canvas or in tiles a server draws is timed alike: the clock stops at the first frame whose top left of the grid, around A2, differs from the frame before the key by at least half as much as the frame 1.5 s later. Escape after each key; the median of five keys on a fresh copy of the workbook, three runs. The screen shows a frame every 8.3 ms, so figures less than that apart are the same frame or the next.
  - OnlyOffice: OnlyOffice shows the digit in its formula bar, and its caret in A2, about 15 ms before the digit shows in the cell: the clock stops at the cell.
  - Collabora Online: Collabora Online shows the digit in its formula bar, and its caret in A2, about 10 ms before its server's tile shows the digit in the cell: the clock stops at the cell.
- **Type and recalc.** Type a number into A2 of plain100k and press Enter, until the grid shows every value that depends on it: K2's row sum, the running totals in column L and, in L1, the last of the 100,000 running totals. So it times the recalculation as well as the typing; how soon the typed digit itself shows is Keystroke. A script in the frame that draws the grid hashes a small copy of its canvases every frame and takes the last change before 5 s without one, in ms from the key press. Each run opens a fresh copy of the workbook, so no run sees another's edit; three runs.
  - Google Sheets: Google Sheets shows the typed number at once, K2 and the running totals on screen after about 1.3 s, and the last total in L1 only after about 2.2 s: the clock stops at L1.
- **Fill.** Select M2:M10001 of plain100k under a formula `=K2*2` in M2 and fill it down with Cmd+D, until the grid settles. Timed as Type and recalc.
  - Excel for the web: Excel sometimes ignored Cmd+D on a fresh copy; such a run was tried again.
  - OnlyOffice: The key is Ctrl+D, which fills down in OnlyOffice.
- **Row insert.** Insert one row near the top of test's largest sheet through the row header's menu, until the grid settles. Timed as Type and recalc, from the mousedown on the menu's item, as Google Sheets acts on the mouseup.
- **Paste and recalc.** Paste 10,000 rows of ten numbers into A2:J10001 of plain100k, until K's row sums, L's running totals and the last total in L1 show the new values. Timed as Type and recalc. The rows are on the clipboard as tab-separated text.
  - Google Sheets: Google Sheets shows the pasted numbers after about 0.6 s, columns K and L on screen after about 2.2 s, and the last total in L1 only after about 3.1 s: the clock stops at L1.
  - OnlyOffice: With an HTML table beside the text, as a copy from another spreadsheet gives, the same paste took 42 s in a trial.
  - Collabora Online: Collabora Online asks in a dialog how to split pasted text, so the clock starts at the mousedown on its OK.

</details>

## Correctness

We recorded the answers by hand in Excel for the web in November 2026, in the formula engine's oracle files. `excel-rows.jsonl` holds 17,584 of them: the formula, the cells it reads and Excel's answer. Rows Excel refused are not in it, and neither are rows with a function such as `NOW()` or `RAND()`, which gives a new value every time. 4 more rows gave an array that Excel did not show in full, so we left them out.

Each row runs in a fresh engine, with the formula in cell U21 of a sheet that holds the cells it reads. Numbers must be equal at 15 significant digits, and texts, true or false values and errors exactly. An array answer is judged by its size and each of its values. A row is:

- **equal** when the engine gave Excel's answer;
- **differs** when it gave another, including where eigen|formula⟩ differs from Excel on purpose, as with dates in January and February 1900 ([FUNCTIONS.md](../FUNCTIONS.md) lists those);
- **not supported** when the engine answered `#NAME?` (an unknown function), `#ERROR!` (a formula it cannot read) or `#N/IMPL!` (IronCalc's answer for a function it has not built) where Excel did not;
- **crashed** when the engine threw an error or took more than 20 seconds.

The rows favour eigen|formula⟩: they were written to test the functions it has, and few call a function only another engine has. They were also chosen to find edge cases, so a share here is about hard cases, not a typical workbook. The last column leaves out "not supported" and "crashed", so it shows how often an engine agrees with Excel when it does answer.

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

Excel has 524 functions, by the list eigen|formula⟩ keeps (`EXCEL_2007_FUNCTIONS` and `EXCEL_FUTURE_FUNCTIONS`). For each engine we counted the names it registers that are on that list: `FUNCTIONS` for eigen|formula⟩, `HyperFormula.getRegisteredFunctionNames('enGB')` and Univer's `ALL_IMPLEMENTED_FUNCTIONS`. IronCalc has no such list, so we typed each name into a cell as `=NAME()` and counted it unless it answered `#NAME?` or `#N/IMPL!`; its names outside Excel's list are therefore not known. Other names are ones Excel does not have, such as Google Sheets functions or older spellings.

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

In speed, none of them was as fast as eigen|formula⟩ in any workload.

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
- Machine: Apple M1 Pro, 10 cores, 32 GB, Darwin 27.2.0 arm64. Versions: Bun 1.4.5, HyperFormula 3.5.0, IronCalc 0.9.1, Univer 1.4.0.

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

## How to run it

The numbers come from one run on 2026-12-02. Scripts write every number in this README from `results.json`; `app.ts` writes the whole-app figures there.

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
