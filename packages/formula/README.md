# eigen|formula⟩

`@workspace/formula` is a headless spreadsheet formula engine: it reads and prints formula text, stores a workbook's cells, evaluates formulas, recalculates what an edit reaches, rewrites formulas when rows, columns, blocks or sheets move, and shows numbers as Excel's number formats do. Its source, `src/`, has no React, no DOM and no Bun or Node API, imports no other workspace package, and has one npm dependency, numfmt, used only for number display. So it runs the same in a browser, on Bun and on Node. The bench and oracle scripts in `scripts/` run on Bun and Node and use their APIs. The oracle is `scripts/oracle.ts`, with its rows mode in `scripts/oracle-rows.ts`, and runs as one script (`bun scripts/oracle.ts --help`).

Excel is the reference: every function it computes is listed in [FUNCTIONS.md](FUNCTIONS.md) with how its answers compare to Excel's.

[benchmark/](benchmark/README.md) compares the engine with HyperFormula, IronCalc and Univer on speed, correctness against Excel's recorded answers, and coverage.

## Status

The engine is built and proven on its own: its tests, Excel's recorded answers and timing gates against today's engine. The product does not run it yet. Three parts are in use: number display through `@workspace/formula/format` (cells, charts, the xlsx importer and exporter), Excel's function inventory through `@workspace/formula/names`, and the row and column index maps of `@workspace/formula/text` (`mapIndex`, `mapSpan`, `GONE`), which today's sheet engine shifts its ranges with.

It computes 219 of Excel's 524 functions. Not built yet: spilled results and the dynamic-array functions (`FILTER`, `SORT`, `SEQUENCE` and their kin), evaluating `LET` and `LAMBDA`, defined names, tables as a live feature (a file's table references are read as the plain ranges they name), 3-D references such as `Sheet1:Sheet3!A1`, and iterative calculation of circular references.

## Entries

| Import | What it exports |
| --- | --- |
| `@workspace/formula` | `Engine`; `EditRefusal`, the error an edit that would lose something throws; the function registry `FUNCTIONS`; the error values `NULL`, `DIV0`, `VALUE`, `REF`, `NAME`, `NUM`, `NA`, `SPILL`, `CALC`, `ERROR` and `errorOf`; the types `SheetSource`, `CellSink`, `Literal`, `FormulaError`, `EditResult`, `RecalcResult`, `Rewrite`, `LineEdit`, `Move` |
| `@workspace/formula/text` | Formula text without an engine. Reading: `parseA1`, `parseA1Range`, `parseStored`, `parseXlsx`, `tokens`, `resolveTables`, `intersect`. Printing: `printA1`, `printStored`, `printXlsx` over `xlsxTree`, which `isLegacy` tells how to spell, `storedKey`, `storedText`, `typedText`. Edits: `editOf`, `mapIndex`, `mapSpan`, `keptFrom`, `keptSpans`, `firstPushed`, `spanEnd`, `GONE`, `sheetEdit`, `transformLines`, `hostClasses`, `referencesOf`, `transformMove`, `bindSheet`, and the types `Edit`, `Span`, `LineEdit`, `SheetEdit`, `Move`. Tables: the types `Table` and `TableFinder` that `resolveTables` takes. Labels and sheet names: `toA1`, `rangeToA1`, `columnIndex`, `columnLabel`, `GRID_ROWS`, `GRID_COLUMNS`, `isLine`, `quoteSheetName`, `sheetNameKey`, `sheetFinder`, `findSheetByName`. The tree: `FormulaNode`, `NodeKind`, `RefKind`, `RefFlag`, `SheetKind`, `Token`, `ERROR_LITERALS`. Limits: `MAX_STORED_LENGTH`, `MAX_NESTING`, `MAX_ARGUMENTS`, and `LAST_SERIAL`, the last day the date line holds |
| `@workspace/formula/format` | `numberDisplay`, `isDateFormat`, `numberFormatError` |
| `@workspace/formula/names` | `isExcelFunction`, `EXCEL_FUTURE_FUNCTIONS` |

In the product only `packages/sheet/src/engine/book/`, where the sheet workbook holds the engine, imports the root entry; a Biome rule refuses it in the rest of `packages/sheet`, so a page loads the engine only through that folder.

The package is a workspace package and is not published. A workspace that needs it lists `"@workspace/formula": "workspace:*"` in its `package.json`.

## Using it

A host gives the engine its sheets, writes cells, runs a recalc and reads values back. A sheet is named by its id, and a cell by its row and column from 0. A cell off the grid, or a number that is NaN or infinite, is refused by a throw, in a write and in a load alike. So is a sheet whose name another sheet has, in any letter case. A read of a cell that is not there answers null, and only a sheet that is not there makes a read throw. A formula is handed over in its stored text, which `@workspace/formula/text` makes from what a person types. `formulaOf` gives it back in the one spelling the engine keeps, so `=sum(RC,1.0)` reads back as `=SUM(RC,1)`, and a reference typed with the name of a sheet the workbook holds reads back bound to its id: `='Sales'!R1C1` as `=[s1]!R1C1`, or as `#REF!` where the bound text would be too long to store. A formula typed with a sheet's name whose stored text would be too long even as typed is kept as handed and reads `#ERROR!`, as text that does not parse. So a host keeps what it reads back, and `Rewrite.lost` is only for a rename or an added sheet that takes a name no sheet had, which binds the formulas of the other sheets typed with it. This example ran with Bun, and the output under it is that run's:

```ts
import { Engine } from '@workspace/formula';
import { numberDisplay } from '@workspace/formula/format';
import { parseA1, parseStored, printA1, printStored } from '@workspace/formula/text';

// A sheet is an id, a name and a walk over its cells: row and column from 0, a value or a formula in stored text.
const find = (name: string) => (name === 'Sales' ? { id: 's1' } : undefined);
const stored = (typed: string, row: number, column: number) => {
    const tree = parseA1(typed, row, column, find);
    if ('reason' in tree) throw new Error(tree.reason);
    return printStored(tree);
};
const engine = new Engine([
    {
        id: 's1',
        name: 'Sales',
        cells: (cell) => {
            cell(0, 0, 120, null);
            cell(1, 0, 80, null);
            cell(2, 0, null, stored('=SUM(A1:A2)*1.21', 2, 0));
        },
    },
], 0, 0, false);

engine.recalc(Number.POSITIVE_INFINITY);
console.log(engine.formulaOf('s1', 2, 0), engine.valueOf('s1', 2, 0));

engine.setValue('s1', 0, 0, 100);
engine.editLines({ insert: true, spans: [[0, 0]], sheet: 's1', rows: true });
const { changed } = engine.recalc(Number.POSITIVE_INFINITY);
console.log(changed, engine.valueOf('s1', 3, 0));

const text = engine.formulaOf('s1', 3, 0) ?? '';
const tree = parseStored(text);
if (!('reason' in tree)) console.log(printA1(tree, 3, 0, () => 'Sales'));
const total = engine.valueOf('s1', 3, 0);
if (typeof total === 'number') console.log(numberDisplay(total, '#,##0.00'));
```

```text
=SUM(R[-2]C:R[-1]C)*1.21 242
[ 0, 0, 3, 3 ] 217.79999999999998
=SUM(A2:A3)*1.21
217.80
```

The stored text holds offsets from the formula's own cell, so inserting a row above moved the formula to row 3 without changing its text. `changed` lists the cells the pass changed as runs down a column: the sheet's place, the column, the first and the last row. `recalc(cap, halt)` takes a cap of how many formulas one pass computes: it starts no formula once it has stored that many, puts back a formula it interrupts, and a later pass goes on where a capped one stopped, so passes of any cap together cost about what one uncapped pass does. `halt`, which a host may leave out, is asked once in about a thousand units of work, inside a formula too, and a yes stops the pass as the cap does, the formula it was in started over by the next pass: a host with a deadline gives one. One formula does at most 2^27 units of work, such as array elements and characters of texts made: past that it stops and is `#CALC!` whole, under `IFERROR` too, as is an ask of `compile`, and a cell that reads it reads `#CALC!` as a value. The cells of a workbook hold at most `MOST_TEXT`, 2^26 characters of text together, typed, kept and computed, counted per cell: a host refuses a write that takes its own text past it, typed or a kept formula's value, told by `hostText()`, a formula whose computed text would take all of it past it is `#CALC!`, and a text replaced, cleared or deleted gives its characters back. The cap of a pass is a count of its own: it never makes a formula `#CALC!`. The clock comes in through `setClock(now, seed)`, which a host calls once for every batch of edits it applies: the next recalc computes every formula that reads the clock or draws again with it, so a recalc never reads the machine. A load takes the clock its values were computed with and says whether a full pass computed them, `new Engine(sheets, now, seed, computed)`: a computed load is trusted whole, a formula with no value being its blank result, and computes nothing at the open; in one that is not, every formula is computed. `settled()` says which a walk is: no write, edit, clock or change of the rows a sheet leaves out waits for a pass, and nothing is left flagged.

`setFormula` and `fillFormula` take a value as their last argument, for the one kind of formula this build cannot evaluate, a 3-D reference or one into another workbook: the cell holds that value at once and keeps it, as an import or a paste brings it, and with none it holds `#REF!` at once, at a load and an added sheet too. For any other formula the value is ignored, and `isGiven` says which kind a cell holds.

`setRowsOut(sheet, hidden, filtered)` says the rows a sheet hides by hand and the rows its filter left out, each list whole and as sorted pairs of a first and a last row that share no row: `SUBTOTAL` and `AGGREGATE` leave them out. The lists are row numbers and the engine moves none with an edit, so a host says them again before the next recalc whenever they changed or an edit moved the sheet's lines; the lists a sheet already holds change nothing, so it may say them after every batch. A `SheetSource` carries the same two lists as `hidden` and `filtered`, which a load and `addSheet` take with the cells: a computed load must come with the rows its values were computed with.

A structural edit answers the formulas it rewrote. A block to move must lie on the grid where it is and where it goes, and an edit that would lose a cell or a formula is refused ([§ Where it differs from Excel](#where-it-differs-from-excel)).

`compile(sheet, text)` compiles a formula's stored text once, parsed, its sheet names bound and its facts worked out, and returns an ask, `(row, column) => value`, that computes it as if it sat in that cell of the sheet and only evaluates. Neither stores anything: no shape, no flag, no record of what it read, so a host holds the ask for as long as it paints with it and drops it. Stored text holds its references as offsets from its cell, so one ask at every cell of a range reads from each, as a conditional-format rule shifted to each cell: a host compiles the rule's stored text, made at the rule's top-left cell, and asks every painted cell, with no rewrite per cell. An ask reads the values the cells hold now, as `valueOf` does: a formula still to be computed gives the value it last held, so a paint during a capped pass computes nothing ahead of it. An ask carries what it found of a range, as a pass does ([FORMULA.md § A range that grows down a block](../../docs/FORMULA.md#a-range-that-grows-down-a-block-is-read-once-per-pass)): `SUM`, `AVERAGE`, `MAX`, `MIN`, `COUNT` or `COUNTA` of a range whose top or bottom row stays put, as in `=$A1>AVERAGE($A$1:$A$100000)`, reads the range at the first ask after a write, an edit or a pass, and every ask after it goes on from what that one found, at any cell and from any text. So a screen painted between the passes of a capped `recalc` reads the range once too. The text does not replace the cell, so anything that reads the asked cell, directly or through other formulas, sees the cell as it is now, where the same text written there would be a loop. Its draws are the ones the cell would make, and its clock is the last batch's. A text that does not parse is `#ERROR!` and one this build cannot evaluate `#REF!`, as in a cell. An ask is true for its text through every write, pass and edit, since stored text names a sheet by its id: a renamed sheet is read under its new name, a removed one is `#REF!` until its id comes back, and an ask on a sheet that is gone throws. A name the text was typed with and no sheet had is looked up at each ask, so it reads the sheet `addSheet` or `renameSheet` gives that name, and once that sheet is renamed it reads the sheet that has the name then, where a cell keeps the sheet it was bound to. Where a sheet's id would make the bound text too long to store, a cell reads `#REF!` and the ask reads the sheet. A text the host's own edits rewrite is a new text to compile. Eight hundred asks, one screen of cells, cost about 0.15 ms for `=A1>10` and 0.5 ms for `=COUNTIF($A$1:$A$1000,A1)>1`, nearly all of it the evaluator, and about 0.2 ms for `=$A1>AVERAGE($A$1:$A$100000)` after the first, which reads the 100,000 rows in about 0.2 ms.

`give(sheet, column, top, bottom, telling)` hands a host copies of a column's rows, cut at the column's end, for a copy of the values it keeps elsewhere, such as the painting thread of an editor whose engine runs in a worker: the kind bytes, the numbers with a text's id, an error's code or 1 for TRUE in their place, and the shape ids, as typed arrays the host may transfer. A `Telling` is what that copy was told: it takes the text behind each id the copies name, and `take()` gives the ones the copy does not hold yet, the texts as one string cut by offsets.

`cells(sheet, sink)` walks the cells of a sheet, or of a block of it, that hold a value or a formula, in column order and in the shape a load takes, so a snapshot is a walk and a load is a walk of a snapshot. A formula still to be computed is reported with the value it last held, which a sink cannot tell from a fresh one, so a host writes `settled()` beside a snapshot and loads it with that flag, never one set by hand: a `true` that is not so is never healed. A build that computes differently makes stored values stale whatever the flag says. The sink must not write to the engine. `nextCell(sheet, column, row, last)` is the same walk as a cursor, the first content row from `row` to `last` or -1, `lastCell(sheet, column, row, first)` is the last content row from `first` up to `row` or -1, `nextInRow(sheet, row, column, last)` is the first content column of a row from `column` toward `last`, either way, or -1, at one check per column it passes and never past `last`, and `columnLength`, `lastRow`, `lastColumn` and `slots()` say how far the content reaches and how many rows the columns hold together.

## The design in ten lines

- A formula is stored as its shape: the canonical text with relative references as offsets and sheets by id. That text is the one key, so equal formulas are one shape, parsed once into an immutable tree (`text/shapes.ts`).
- A sheet's cells are typed column planes: parallel typed arrays of values and shape ids, and texts as ids into one string table per workbook (`store/`).
- One recursive evaluator walks a shape's tree with the formula's cell as an argument (`eval/evaluator.ts`).
- Recalc is on demand: reading a cell that is still to be computed computes it first, so the order and the loops come from the reads (`recalc/recalc.ts`).
- Arrays are always on: an operator or a scalar parameter given an array runs once per element, and an array stores one element for a run of equal ones, so a whole column costs its cells (`eval/elementwise.ts` for an operator, which reads a range from its columns, `eval/lift.ts` for a call, `values/value.ts`). One column compared with one value by `=` or `<>` answers from the column's index of the rows each value sits in: the answers are an array of runs, one element per stretch of rows that answer the same, and no cell is compared once the index stands, the first ask at a version reading the cells (`eval/selection.ts`). `*`, `MATCH`, `XLOOKUP`, `SUM` and `SUMPRODUCT` then read runs, so `MATCH(1,(A:A=x)*(B:B=y),0)` costs the rows that match and no special case knows the idiom. The index also lists where a column holds an error and where it is empty, so a key a blank equals (`0`, `""`, `FALSE`, an empty cell) and a column that holds an error answer from it too. A comparison spends the runs it stores, the same at a first ask as from the index, against the work a formula may do and against the cap of a pass, where it counted every row: a formula of many long comparisons that was `#CALC!` now computes, and a capped pass computes more such formulas before it stops. The index stays until the column changes, about 100 bytes a row where every key is distinct. `<`, `>`, a row and a block are compared as before. A rank, a k-th value and a count above, below or beside a value answer from the column's order: its numbers sorted, built at the first ask of a version, and its text keys in order, built at the second, each held until the column changes (`store/column-index.ts`). So `RANK`, `LARGE`, `SMALL`, `MEDIAN`, `PERCENTILE`, `QUARTILE` and `COUNTIF` with `<`, `<=`, `>`, `>=` or `<>` over one range cost about a microsecond an answer where each read the column, and an equality `COUNTIF` counts the rows of its key without reading them ([FORMULA.md § A rank and a count above a value](../../docs/FORMULA.md#a-rank-and-a-count-above-a-value-answer-from-the-columns-order)).
- The reverse index, which formulas read a cell, has entries per block of cells of one shape, not per cell, and is derived, never patched: a sheet's blocks are found again from its columns once its formulas change, each is filed under the sheets it reads, by id, and only the sheets a changed sheet reads are listed again, so an edit visits the blocks on its sheets and the blocks that name them (`recalc/reverse-index.ts`). A reference a formula works out as it runs, as `OFFSET` does, is recorded when it runs and listed beside them, so such a formula is computed again only when a cell it read changed (`Recalc.record`).
- A structural edit is one transform of stored text, worked out once per stretch of hosts with one outcome, on top of `mapIndex` and `mapSpan`, the one rule for where an index goes (`edit/`). A line edit lists spans of rows or columns, ascending with no two touching, and takes them all at once: one plan and one pass over each column, with the result of the spans one by one. It asks a shape's references, not its tree: a stretch is cut only where an outcome can differ, and a formula none of whose references the edit reaches is neither walked nor printed, whatever its length.
- A function is one row: a name, a list of parameter words and a body. The call wrapper reads, coerces and checks every argument, so the body only computes (`functions/registry.ts`, `eval/call.ts`).
- Numbers compare and round on the 15 digits Excel holds, and text orders by the engine's own rule, so neither depends on the machine (`values/precision.ts`, `values/text-order.ts`). The trigonometric, logarithmic and hyperbolic functions use the runtime's `Math` and can differ in the last digit between runtimes.
- No clock, no locale, no module-level state: the time and the seed of the draws come in with every batch of edits (`setClock`), and a draw is a function of that seed and its cell, so every reader of the same edits computes the same values.

## Tests and type check

```bash
cd packages/formula
bun test --isolate ./src/test/<folder>/     # one folder: edit, eval, format, functions, recalc, store, text, values
bun run test                                # the whole package
bun run typecheck
```

Tests live in `src/test/`, one folder per source folder. `src/test/functions/functions-list.test.ts` fails when FUNCTIONS.md and the functions the engine computes disagree.

## Rules for contributors

- `src/` imports no workspace package, no React, DOM, Bun or Node API, and one npm package, numfmt, only in `src/format/`. A Biome rule refuses any other import. The scripts in `scripts/` may use Bun and Node.
- No module-level mutable state, no options object, no `Date`, `Intl`, `localeCompare` or `toLocale*`, no clock, no `eval`. It runs the same on Bun and Node.
- Performance is a goal: plain loops over typed arrays, a `switch` on an integer kind, no class per node kind, no callbacks into shared loops, no string-keyed stores.
- Tests come first and fail first, and pin behavior through the public path. A test that passes on its first run is proven by a deliberate mutation that makes it fail.
- Excel's recorded answer comes before a ruling on Excel's behavior. Where the engine answers differently on purpose, the case goes into FUNCTIONS.md with both answers. No code imitates an Excel limit or bug: the engine accepts more where the meaning is clear, and refuses only where one text would mean two things.

## Adding a function

- A function is one row in its family's file under `src/functions/`: `fn('NAME', [parameters], body)`. `functions/library.ts` gathers the families into the one list a call is looked up in.
- A parameter is a word from `functions/registry.ts`, and that file is the whole vocabulary. Scalar words say how one value is read: `NUMBER`, `INTEGER`, `SERIAL` for a date, `TEXT`, `BOOLEAN`, `ANY`, `LAZY` for an argument evaluated only when picked. Range words say what a body gets of a range: a family that counts every value (`NUMBERS`, `COUNTED`, `FILLED`, `TRUTHS`, `FACTORS`, `NUMBERS_A`, `MODES`), `TEXTS`, `PAIRS`, `TABLE`, `WHERE` and `MATCHED` for criteria, `REFERENCE`. Modifiers such as `optional`, `skippable`, `defaulted`, `rest`, `strict` and `addin` say how an argument may be left out, repeat or refuse a boolean.
- Before the body runs, the wrapper has checked the count, read every argument left to right, run the call once per element of an array, computed every cell of every range and found the first error. So a body never coerces, tests for an error or reads a cell: it returns a number, a text, a boolean, `null` for a blank, or an error constant for an input outside its domain.
- A NaN or an infinity becomes `#NUM!`, a negative zero 0, and a text past 32,767 characters `#VALUE!`, without the body's help.
- `NOW` and `RANDOM` hand a body the time of the last batch of edits and a draw. `ENGINE` hands it the few facts of the workbook no argument carries; its list is closed by a test (`src/test/functions/gates.test.ts`).
- A family file imports only the registry, the error values and the kernels of `src/values/` and `src/format/`; a Biome rule refuses `eval/`, `store/` and `recalc/`. A row that breaks a rule of its own, such as a required parameter after an optional one, throws when the module loads.
- First type the function in Excel with the inputs that tell the words apart: an empty argument, a boolean, a range, an error, an array. Its tests in `src/test/functions/` carry Excel's answers.
- Then add the name to FUNCTIONS.md with its status, or `functions-list.test.ts` fails.
- A function that needs a word the registry lacks is a design change: stop and ask before adding one.

## Where it differs from Excel

These choices are decided and apply to many functions. FUNCTIONS.md gives an example of each, with Excel's answer and ours, and the function-by-function differences.

- The day line: day 0 is 30 December 1899, there is no 29 February 1900, and dates run from the year 1 to 9999. Excel's dates in January and February 1900 are one day off from ours.
- An empty text in arithmetic is 0, where Excel answers `#VALUE!`.
- A formula whose result is blank leaves its cell blank, as in Google Sheets, where Excel shows 0.
- A date typed without a year is a number only to `DATEVALUE` and `TIMEVALUE`.
- Text length is counted in UTF-16 units, so an emoji is 2 characters.
- A one-cell array is a single value.
- No 255-character limit on texts that Excel refuses past 255.
- Approximate searches assume sorted data, as Excel's documentation requires.
- A 3-D reference is not computed: a formula loaded or written with a value keeps it and a typed one is `#REF!`.
- Hidden and filtered rows are what the host last said (`setRowsOut`): `SUBTOTAL` and `AGGREGATE` follow Excel's rule for each code and option, and `AGGREGATE`'s even options keep filtered rows, which Excel documents and no recording settles.
- An insert of rows or columns that would push a cell with content past the last line throws `EditRefusal` with the reason `grid-end`, as Excel refuses it. An edit that would rewrite a formula to more than 8,192 stored characters (`MAX_STORED_LENGTH`, Excel's number counted in the stored text, which can run longer than the typed one) throws it with `too-long`, where Excel has no such case. A host must expect `grid-end` from `editLines` only and `too-long` from `editLines`, `moveCells`, `addSheet` and `renameSheet`, and finds the workbook as it was.
- Number display is numfmt's, with a few known gaps in `TEXT`.
