<!-- From here to the closing line, the formula benchmark's readme.ts writes this from its results.json. -->

### Against open source engines

We benchmarked the engine against three open source JavaScript spreadsheet engines: [HyperFormula](https://hyperformula.handsontable.com/) and [Univer](https://univer.ai/), both TypeScript, and [IronCalc](https://www.ironcalc.com/), written in Rust and compiled to WebAssembly. All four ran on Bun, the runtime Eigen's server uses. {{engines-won}}

Each bar shows how many times longer an engine took than Eigen on the same workload, so lower is better. For example, 2,000 exact VLOOKUPs over 100,000 rows took Eigen {{lookup-ours}}{{lookup-theirs}}.{{bar-gaps}}

![Calculation time of HyperFormula, IronCalc and Univer, with Eigen as 1×](/data/about/media/sheets-speed.svg)

<details>
<summary>What {{bar-first}} to {{bar-last}} test</summary>

{{bar-names}}

</details>

### Keeping the UI out of the way

A fast engine isn't enough if the UI freezes while it calculates. In Eigen the engine runs in a web worker, off the main thread that paints the grid. The grid draws from its own copy of the cells, so scrolling never waits on a recalculation. What you type appears at once, and the formulas that depend on it follow a moment later.

### Against Google Sheets, Excel and self-hosted suites

Open source engines are one thing, but the real baseline is Google Sheets and Excel, and for teams that host their own office, OnlyOffice and Collabora Online. We timed [the full apps](https://github.com/eigen-is/eigen/blob/main/packages/formula/benchmark/README.md#the-whole-app-against-google-sheets-excel-for-the-web-onlyoffice-and-collabora-online) on the same files, in Chrome, on the same machine. {{app-about-lead}}

{{app-about-figures}} Collabora Online scrolls as smoothly as Eigen, but it shows mostly empty cells while it scrolls.

{{app-about-table}}

{{app-about-note}} The [benchmark README](https://github.com/eigen-is/eigen/blob/main/packages/formula/benchmark/README.md#the-whole-app-against-google-sheets-excel-for-the-web-onlyoffice-and-collabora-online) says how each row is measured.

<!-- End of what readme.ts writes. -->
