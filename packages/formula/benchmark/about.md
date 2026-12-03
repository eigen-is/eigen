<!-- From here to the closing line, the formula benchmark's readme.ts writes this from its results.json. -->

### Against open source engines

We benchmarked the engine against three open source JavaScript spreadsheet engines: [HyperFormula](https://hyperformula.handsontable.com/) and [Univer](https://univer.ai/) (both TypeScript), and [IronCalc](https://www.ironcalc.com/) (written in Rust and compiled to WebAssembly).

In the chart, each bar shows how many times slower an engine was than Eigen for the same workload. Lower is better. For example, 2,000 exact VLOOKUP calls over 100,000 rows took Eigen {{lookup-ours}}.{{lookup-theirs}}{{bar-gaps}}

![Calculation time of HyperFormula, IronCalc and Univer, with Eigen as 1×](/data/about/media/sheets-speed.svg)

<details>
<summary>What {{bar-first}} to {{bar-last}} test</summary>

{{bar-names}}

</details>

### Keeping the UI out of the way

A fast engine isn't enough if the UI blocks while it calculates. In the editor, the engine runs inside a web worker, off the main thread that paints the grid. The grid renders from its own copy of the cell data, so scrolling never waits on a recalculation. What you type appears immediately, and any dependent formulas update a moment later.

### Against Google Sheets, Excel and self-hosted suites

Open source engines are one thing, but the real baseline is Google Sheets and Microsoft Excel, and for a team that hosts its own office, OnlyOffice and Collabora Online. We timed [the full apps](https://github.com/eigen-is/eigen/blob/main/packages/formula/benchmark/README.md#the-whole-app-against-google-sheets-excel-for-the-web-onlyoffice-and-collabora-online) against each other on the same files, in Chrome on the same machine.

Opening a workbook with 125,000 formulas takes {{app-opens}}. Pasting 10,000 rows of ten numbers and recalculating takes {{app-pastes}}.

{{app-about-table}}

{{app-about-summary}} Collabora Online's frames are short because it shows the tiles its server has drawn so far, often before the cells have values.

<!-- End of what readme.ts writes. -->
