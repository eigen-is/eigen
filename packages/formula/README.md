# eigen|formula⟩

`@workspace/formula` is the formula engine of Eigen's spreadsheet. It is headless: it reads formula text, holds a workbook's cells, computes the formulas and recomputes what an edit reaches. It also rewrites formulas when rows, columns, blocks or sheets move, and shows numbers the way Excel's number formats do.

We wrote it from scratch instead of using an existing library. The source in `src/` is about 15,000 lines of TypeScript. It has no React, no DOM and no Bun or Node API, and it imports no other workspace package. Its one npm dependency is [numfmt](https://github.com/borgar/numfmt), for number display. So it runs the same in a browser, on Bun and on Node.

Excel is the reference. [FUNCTIONS.md](FUNCTIONS.md) lists every function the engine computes and how its answers compare to Excel's. [benchmark/](benchmark/README.md) compares it with HyperFormula, IronCalc and Univer on speed, on correctness against Excel's recorded answers and on coverage. [docs/FORMULA.md](../../docs/FORMULA.md) explains how it works and why.

## Status

The engine runs in the product. In the sheet editor it lives in a web worker (`packages/sheet/src/engine/book/book-worker.ts`), and the grid paints from its own copy of the values (`value-view.ts` in the same folder). On the server the same workbook code computes a sheet for export, preview, search and import (`apps/api/src/lib/document/sheets.ts`).

It computes 231 of Excel's 524 functions. A name it does not know answers `#NAME?`. Not built yet:

- spilled results, and the dynamic-array functions such as `SORT`, `UNIQUE` and `SEQUENCE` (an array result shows its top-left value)
- `LET`, `LAMBDA` and their helpers
- the financial, engineering, database and cube functions, and every distribution but the normal one
- defined names and tables as live features (the xlsx importer writes them into the formulas as the plain ranges they name)
- 3-D references such as `Sheet1:Sheet3!A1`, and references into other workbooks
- iterative calculation: every cell on a circular reference holds `#REF!`

## Entries

The package has four entries. Only the root one holds the engine.

| Import | What it is for |
| --- | --- |
| `@workspace/formula` | The engine (`Engine`), the function registry, the error values and the types a host needs. |
| `@workspace/formula/text` | Formula text without an engine: parse and print A1, stored and xlsx text, rewrite references for an edit, A1 labels and sheet names, grid limits. |
| `@workspace/formula/format` | Number display: `numberDisplay(value, format)`, `numberColor(value, format)` and their helpers, and a format's tokens (`formatTokens`) for a file format that writes them its own way. |
| `@workspace/formula/names` | The functions the engine computes with their argument counts, and Excel's full list of names, without the engine. The formula editor's suggestions read it. |

A page should not load the engine by accident, so a Biome rule lets `packages/sheet` import the root entry only under `src/engine/book/` and in tests. `packages/lib` gets only `/format` and `/text`.

The package is not published. A workspace that needs it adds `"@workspace/formula": "workspace:*"` to its `package.json`.

## Using it

A host loads its sheets, runs a recalc and reads values back. A sheet is named by its id. A cell is a row and a column, both counted from 0. Formulas go in as stored text, where a reference is an offset from the formula's own cell (`R[-2]C`) and another sheet is named by its id. `parseA1` and `printStored` turn what a person types into that text, and `parseStored` and `printA1` turn it back.

This runs with `bun`, and the output below is from a real run:

```ts
import { Engine } from '@workspace/formula';
import { numberDisplay } from '@workspace/formula/format';
import { parseA1, parseStored, printA1, printStored } from '@workspace/formula/text';

// The engine keeps formulas in stored text. parseA1 reads what a person types at a cell.
function stored(typed: string, row: number, column: number): string {
    const tree = parseA1(typed, row, column, () => undefined);
    if ('reason' in tree) throw new Error(tree.reason);
    return printStored(tree);
}

const engine = new Engine(
    [
        {
            id: 's1',
            name: 'Sales',
            cells: (cell) => {
                cell(0, 0, 120, null);
                cell(1, 0, 80, null);
                cell(2, 0, null, stored('=SUM(A1:A2)*1.21', 2, 0));
            },
        },
    ],
    0,
    0,
    false,
);
engine.recalc();
console.log(engine.formulaOf('s1', 2, 0), engine.valueOf('s1', 2, 0));

// Change a value, insert a row above, and recalc.
engine.setValue('s1', 0, 0, 100);
engine.editLines({ insert: true, spans: [[0, 0]], sheet: 's1', rows: true });
engine.recalc();

const total = engine.valueOf('s1', 3, 0);
const tree = parseStored(engine.formulaOf('s1', 3, 0) ?? '');
if (!('reason' in tree)) console.log(printA1(tree, 3, 0, () => 'Sales'));
if (typeof total === 'number') console.log(numberDisplay(total, '#,##0.00'));
```

```text
=SUM(R[-2]C:R[-1]C)*1.21 242
=SUM(A2:A3)*1.21
217.80
```

The inserted row moved the formula down to row 3, but its stored text did not change, because the references are offsets. Printed back as A1 it now reads `A2:A3`.

The last three arguments of `new Engine(sheets, now, seed, computed)` are the time, the seed for random draws, and whether the values in the sheets were computed by a full pass. The engine never reads the machine's clock. A host calls `setClock(now, seed)` with every batch of edits, so `NOW()` and `RAND()` give the same answer on every machine that applies the same edits. A host with a deadline passes `recalc` a `halt` function, which stops the pass and leaves `settled()` false.

The rest of the API is in `src/recalc/engine.ts`, one comment per method. The ones a host uses most: `setFormula`, `fillFormula`, `clear`, `editLines`, `moveCells`, `addSheets`, `renameSheet`, `cells` to walk a sheet for a snapshot, and `compile`, which turns a formula into a function you can ask at any cell, for conditional formatting. An edit that would lose a cell or a formula throws `EditRefusal` and leaves the workbook as it was.

## How it works

FORMULA.md has the full story. Five ideas carry most of it. A formula is stored once for all the cells that share it, so a formula filled down 100,000 rows is one string, parsed once. Cells live in typed arrays, one set per column, so most arithmetic allocates nothing. Recalc is on demand: reading a cell that is still to be computed computes it first, so the order comes from the reads. A column keeps an index of its values, so a lookup or a `COUNTIF` doesn't scan the whole column each time. And a function is one row of data, whose call wrapper reads and checks every argument, so the body only computes.

## Where it differs from Excel

Mostly it follows Excel, and where it doesn't, it is on purpose. Dates follow Google Sheets: day 0 is 30 December 1899 and there is no 29 February 1900, so dates in January and February 1900 are one day off from Excel. An empty text counts as 0 in arithmetic. A formula whose result is blank leaves its cell blank, where Excel shows 0. A circular reference is `#REF!`. FUNCTIONS.md gives an example of each choice with both answers, and FORMULA.md says why.

## Tests and type check

```bash
cd packages/formula
bun run test                              # the whole package, about two minutes
bun test --isolate ./src/test/text/       # one folder
bun run typecheck
```

Tests live in `src/test/`, one folder per source folder: `edit`, `eval`, `format`, `functions`, `recalc`, `store`, `text` and `values`. `src/test/functions/functions-list.test.ts` fails when FUNCTIONS.md and the registry disagree.

The [oracle script](scripts/oracle.ts) compares the engine with Excel's recorded answers and with the cached values in real xlsx files. Run `bun scripts/oracle.ts --help` to see how.

## Adding a function

1. Type the function in Excel with inputs that tell the cases apart: an empty argument, a boolean, a range, an error, an array. Write down Excel's answers.
2. Add one row to its family's file in `src/functions/`, such as `fn('ABS', [NUMBER], Math.abs)`. The parameters are words from `src/functions/registry.ts`, such as `NUMBER`, `TEXT` or `NUMBERS` for every number in a range, and modifiers such as `optional` and `rest`. The wrapper coerces every argument and catches every error before the body runs, so the body only computes and returns a number, a text, a boolean, `null` for a blank or an error.
3. Add tests with Excel's answers in `src/test/functions/`.
4. Add the function to FUNCTIONS.md with its status, or `functions-list.test.ts` fails.

If no word in the registry fits, stop and ask before adding one. That is a design change, not a new function.

## Rules for contributors

These are checked by Biome and by `scripts/check-standards.ts`, both part of `bun run check`:

- `src/` imports no other package. Only `src/format/` imports numfmt. The scripts in `scripts/` may use Bun and Node.
- A function body in `src/functions/` does not import the evaluator, the store or the recalc. It gets what it needs through a registry word.
- No `Date`, `Intl`, `performance`, `Math.random`, `localeCompare` or `toLocale*`, and no module-level state. The time and the random seed come in through `setClock`, so every machine computes the same values.
