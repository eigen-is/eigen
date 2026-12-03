<!-- From here to the closing line, the formula benchmark's readme.ts writes this from its results.json. -->

We compared it with three open source engines that run in JavaScript. [HyperFormula](https://hyperformula.handsontable.com/) and [Univer](https://univer.ai/) are written in TypeScript. [IronCalc](https://www.ironcalc.com/) is written in Rust and runs in the browser as WebAssembly. Each bar shows how many times longer an engine took than ours for the same job. Lower is better. 2,000 exact VLOOKUPs over 100,000 rows took us {{lookup-ours}}.{{lookup-theirs}}{{bar-gaps}}

![Calculation time of HyperFormula, IronCalc and Univer, with ours as 1×](/data/about/media/sheets-speed.svg)

<details>
<summary>What {{bar-first}} to {{bar-last}} are</summary>

{{bar-names}}

</details>

A fast engine is not enough. In the editor the engine runs in a web worker, off the thread that paints the grid. The grid paints from its own copy of the cells, so scrolling never waits for a recalculation. What you type shows at once, and the formulas it changes follow a moment later.

The real standard is of course Google Sheets and Microsoft Excel. So we timed [the whole app](https://github.com/eigen-is/eigen/blob/main/packages/formula/benchmark/README.md#the-whole-app-against-google-sheets-and-excel-for-the-web) against Google Sheets and Excel for the web, on the same files, in one Chrome on one machine. A workbook with 125,000 formulas opens in {{app-opens}}. Pasting 10,000 rows of ten numbers and recalculating takes {{app-pastes}}.

{{app-about-table}}

{{app-about-summary}}

<!-- End of what readme.ts writes. -->
