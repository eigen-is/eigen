# Formula engine

> **TLDR:** The formula engine computes the formulas of a Sheets workbook. It holds the cells, recomputes only what an edit reaches, and rewrites references when rows, columns or cells move. It has no grid, no screen, no clock and no locale of its own, so the editor and the server compute the same values from the same edits. A formula is stored once as text relative to its own cell, so a formula filled down ten thousand rows is one text, parsed once. The code is `packages/formula/` (`@workspace/formula`), a leaf package whose only dependency is numfmt.

The engine is a library. A host is the program around it: the Sheets workbook in `packages/sheet/src/engine/book/`, which the editor runs in a web worker and the API runs when it reads a document or folds its log of edits into a fresh saved copy ([SHEETS.md § The workbook model](SHEETS.md#the-workbook-model)). The host holds one `Engine` (`src/recalc/engine.ts`) per workbook. It loads the sheets, writes values and formulas, makes structural edits such as inserting rows, and calls `recalc`, which computes what changed and returns the cells whose value moved. A sheet is named by its id and a cell by its row and column, counted from 0.

The host's cells are the truth. The engine keeps a computed copy that a second load would rebuild in full. Inside it each column is a few typed arrays with one slot per row. A formula cell holds the id of a shape: one distinct formula text with its parsed tree, shared by every cell that holds that text.

That works because of how a formula is stored. A person types `=SUM(A1:A3)` at D5, and the cell stores `=SUM(R[-4]C[-3]:R[-2]C[-3])`: each reference as an offset from its own cell, and another sheet by its id instead of its name. Filled down, every cell of the column stores the same text, so the engine parses it once. Renaming a sheet changes no formula, because no formula holds the name.

A pass is one `recalc` call. A batch is the group of edits one person made at once, which the host applies together, and with each batch the host hands the engine a clock: the author's time and a seed for random numbers. The engine owns no other clock, no locale and no state outside its `Engine`. So every reader that applies the same batches with the same clocks ends with the same values, on any machine. Most of the design follows from that, and from the shared formula text.

A few things surprise people:

- [The day line (which serial number is which date) is Google's](#the-day-line-is-googles-not-excels), so a date in January or February 1900 is one day earlier than in Excel.
- [Empty text is 0 in arithmetic](#empty-text-is-0-in-arithmetic).
- [A formula whose result is blank leaves its cell blank](#a-blank-result-leaves-its-cell-blank-as-in-google-sheets).
- [A cell on a loop holds `#REF!`](#a-loop-is-found-by-computing-it-and-every-cell-on-it-holds-ref).
- [`NOW` and `RAND` change with every batch of edits and every structural edit, and only then](#the-clock-moves-with-every-batch-of-edits).
- [A table reference becomes a plain range at import](#a-table-reference-becomes-a-plain-range-at-import).

## It is a leaf that computes the same on every machine

The engine runs unchanged in the browser, in Bun and in Node. It imports no other workspace package and no runtime API, numfmt only under `src/format/`, and reads no clock and no locale. Biome refuses `Date`, `Intl`, `performance` and `globalThis` in the package. `scripts/check-standards.ts` fails on any module-level state, `Math.random` or locale call: a hard zero, not a ratchet.

Accepted: the transcendental functions, such as `LN`, `EXP`, `LOG`, the trigonometric and hyperbolic ones and the normal distribution, use the runtime's `Math`, which can differ between Bun and Node in the last bit, and now and then in the 15 digits a cell shows. Arithmetic and `^` never differ, and a rare last-bit difference is not worth a numeric library of our own. Reopen if a tab and the server show different values for one.

| Entry | What it holds |
|---|---|
| `@workspace/formula` | The engine, the function registry `FUNCTIONS`, `staysFixed` and the error values |
| `@workspace/formula/text` | The parser and printers, A1 labels, sheet names, the edit transforms, the xlsx dialect, the stored-format constants and the reading of a typed number or date |
| `@workspace/formula/format` | Number display, what kind of number a format shows, and `isError` |
| `@workspace/formula/names` | The function names and their argument counts, for the formula editor's hints |

The root entry is the whole engine, so a biome rule lets `packages/sheet` import it only under `src/engine/book/` and its tests. That code runs in the worker, and the page's bundle does not carry it. `packages/lib`, which every app and the server load, imports only `/format` and a few names from `/text`, its stored-format constants, the sheet-name key and finder, the range parser and the date serials ([ARCHITECTURE.md § Dependency direction](ARCHITECTURE.md#dependency-direction)).

## No other engine's code is translated into it

The engine is built from written rules: Excel's recorded answers, and notes on how LibreOffice Calc and HyperFormula solve a problem, written by someone who read their code, never by the one who builds from them. No code of another engine is translated. HyperFormula is GPLv3 and Calc MPL 2.0 and LGPL, while Eigen is MIT, so a translated function would bring its license with it. A fix starts from Excel's recorded answer, not from another engine's source.

## A formula has four spellings and one tree

One lexer and one Pratt parser in `src/text/` read every spelling into the same immutable tree, and one printer per spelling writes it back.

| Spelling | Reader, printer | What it is |
|---|---|---|
| Typed | `parseA1`, `printA1` | A1 as a person types it; a sheet name becomes an id |
| Stored | `parseStored`, `printStored` | What a cell holds: offsets in R1C1, sheets by id, so `=Data!$B$2` is `=[id]!R2C2` |
| File | `parseXlsx`, `printXlsx` | An xlsx `<f>`: A1 without the `=`, with Excel's prefixes |
| OpenFormula | `openFormulaText`, `printOpenFormula`, `parseOpenRange` | An ods `table:formula`: `of:=SUM([.A1:.B2];[$Data.C3])`, and an address alone: `$Data.A1:.B2` |

The stored text is canonical: equal formulas print equal text. Text that does not parse is not refused. It is stored behind a second `=`, which no grammar reads as a formula, so it shows again exactly as typed and evaluates to `#ERROR!` (`storedText` in `src/text/typed.ts`).

The parser keeps Excel's limits: 64 levels of nesting, 255 arguments and 8,192 characters (`MAX_STORED_LENGTH`). We count the stored text, not the typed one, since that is what a cell keeps, an op carries and a load reads.

Accepted: a long formula with many references to other sheets can be refused where Excel takes it. The longest formula in our corpus, the real xlsx files we test against, stores 3,364 characters. The bound counts the sheet's id in each reference, so on a tab made in Eigen it is reached from about 1,900 typed characters. Reopen if a real file meets the bound.

## Equal stored text is one shape

The shape table (`src/text/shapes.ts`) gives each distinct stored text a small id, which a cell holds; 0 means no formula. A formula is keyed by the text its tree prints, not the text the host handed in, so `=sum(R[5]C,1.0)` and `=SUM(R[5]C,1)` are one shape. A shape keeps its text, its tree and its facts: what the tree says about every cell that holds it, worked out once (`shapeFacts` in `src/eval/facts.ts`), such as whether it reads the clock. A shape no cell holds is forgotten when the reverse index is rebuilt, and its id is given out again, so an id means one shape only while a cell holds it.

## A cell is a slot in four typed column planes

A column (`src/store/column.ts`) is four typed arrays over its rows: the kind of value with the pass's flags in its high bits, a number, a text id or error code, and a shape id. Writing a number allocates nothing. A column ends at its last cell, and the empty columns before a sheet's last one share one frozen empty column. So a sheet costs its cells, not the grid.

Accepted: a column costs its last row, 17 bytes a row, so one cell on the grid's last row reserves about 18 MB. The pages are only handed out when touched, but a row delete touches them all. Reopen if real files put cells near the bottom of the grid.

Texts live in a string table (`src/store/strings.ts`): each distinct text once under an id, beside the id of its upper-cased key, so two texts compare as two integers. A sweep at the start of a pass forgets texts no cell holds once the table has doubled since its last sweep. A count per id would be cheaper, but one miscount would show a wrong text.

## Values are plain JavaScript, errors are frozen objects

A number, a text and a boolean are the JavaScript types, and a blank is `null` (`src/values/value.ts`). An error is one frozen object per kind, compared by identity (`src/values/errors.ts`).

Each coercion is one function for operators and arguments alike (`src/values/coerce.ts`). A text is a number when `parseNumber` (`src/values/parse-number.ts`) reads it as one, and a failed coercion is `#VALUE!`. A typed cell takes its numbers and dates from the same file but lets fewer texts through, so `1/2/2026` is a date in a formula and text in a cell ([SHEETS.md](SHEETS.md#typed-text-is-read-by-one-reader-with-no-locale)). All values have one order (`src/values/compare.ts`): numbers, then texts, then FALSE, then TRUE. Numbers compare at Excel's 15 significant digits, so `=0.1+0.2=0.3` is TRUE, but arithmetic keeps every bit.

Text compares on its upper-cased key, so case never matters. Its order is the engine's own, set by Excel's recorded rows (`src/values/text-order.ts`). The runtime's collation follows the language data of whichever browser or server runs it, and a sorted lookup must find the same row on every tab and on the server.

## One evaluator, and arrays are always on

The evaluator (`src/eval/evaluator.ts`) is one recursive function over a shape's tree, given the cell the formula sits in. When it reads a cell that still has to be computed, it computes that cell first. So the order of a pass comes from the reads themselves, and nothing works out an order ahead.

There is no array-formula mode. An operator with a range or an array on either side gives an array, element by element, reading a range where its cells lie (`src/eval/elementwise.ts`). A function that wants one value and gets an array is lifted: it runs once per element (`src/eval/lift.ts`). An array stores one element for a run of equal ones, so a column of blanks costs one element. The engine has no spill: a cell holds the top-left value of an array result.

## A formula is bounded in memory and work

One array stores at most 2^24 elements, and one formula does at most 2^27 units of work: elements made, characters of text made, numbers added (`MOST_STORED` and `MOST_WORK` in `src/recalc/recalc.ts`). An element that is a reference counts as 17, about its size in bytes against a number's 8. Past either bound the formula stops and is `#CALC!` whole, so an `IFERROR` inside it does not catch it: a bound the formula could catch would let it go on and spend the bound again. Without such a bound, which Excel lacks, one formula can take gigabytes and get the server's process killed.

## A function is one row of words

A function is one line in its family's file under `src/functions/`: `fn('NAME', [parameters], body)` (`src/functions/registry.ts`). Each parameter is a word, such as `NUMBER`, `TEXT`, `LAZY` or `NUMBERS`, that says how its argument is prepared: coerced to one kind, kept as a reference, evaluated only if the body picks it, or flattened from every range into a list. The call wrapper (`src/eval/call.ts`) does it all before the body runs. So a body only computes. It never coerces and never reads a cell itself. A function that asks the workbook, such as `ISFORMULA`, `SHEETS` or `CELL`, gets it through the `ENGINE` word. A body checks for an error only where errors are its subject, as in `ISERROR` and `IFERROR`. A biome rule refuses imports of the evaluator, the store, the recalc and the coercions in a family file. The order the wrapper works in decides which error a call answers. A name not in `FUNCTIONS` is `#NAME?`.

To pick a word, try the function in Excel first. What Excel answers for a text, a boolean, an empty argument, a fraction and a range at that place decides it. A word the vocabulary lacks is added to the registry, never written inside a body.

## A pass computes what the writes reach, and can stop

The reverse index (`src/recalc/reverse-index.ts`) answers which formulas read a cell. It is built from blocks, rectangles of cells that hold one shape, filed under the sheets their references read. It is rebuilt per sheet when that sheet's formulas change, never patched, so it cannot drift from the cells.

A pass first marks: from the cells written since the last pass it flags every formula that reads one, then every formula that reads a flagged one. Then it computes the flagged cells, each computing what it reads first. A column keeps its pending rows as a few sorted spans, not one flag per row. So a lookup asks only those spans whether its data still waits for a pass. A pending total above the data does not make each lookup walk the data. A chain of a hundred thousand formulas would overflow the stack, so the cells in progress share a depth budget (`BUDGET`); past it the calls are dropped by a throw and picked up again from the list of cells in progress. A throw costs a little for every frame it drops, and many times that with a debugger attached, so the first cell of a column that throws while it reads further down its own column is put back instead, and a second walk computes it: a total above a running sum then waits for the walk to compute the sum in order, with no throw. Only the walk's own column, since the walk is sure to reach that: a chain along a row put back once a column would be thrown away once a column. A formula past its work throws too, and the pass catches that as well: a catch in each formula would catch every deeper throw and throw it again. Accepted: a formula that reads spent cells one by one starts again after each.

A host with a deadline, the server's fold, passes `recalc(halt)`. The pass asks `halt` once every 1,024 units of work, counting formulas, function calls and the cells a range reads, so it can stop inside one slow formula, such as a `COUNTIFS` over a million rows. That formula stays flagged, `settled()` is false, and the next pass starts it over. Work the pass does not count cannot be stopped midway, such as building a column's index (about 70 ms at a million rows). The server's kill of its fold process stays the last bound.

## A load is computed whole or not at all

A formula whose result is blank and a formula never computed both have no value, and a value left by a halted pass is stale. Nothing in the cell shows which. So a load says once whether its values are computed: `new Engine(sheets, now, seed, computed)`. With `computed` true, every value is what a full pass computed, a formula with no value is a blank result, and the open computes nothing. With it false, the first pass computes every formula, as for an xlsx import. One corpus workbook has 18,669 formulas that are blank by rule, which would cost 1.6 s at every open if read as never computed.

`settled()` says whether nothing waits for a pass. A host writes it beside what it walks out of the engine, as the sheet workbook's `content()` does, and never sets the flag by hand: a `true` that is not so is never healed, since nothing reads those values again until a write reaches them.

A shape's facts are flags worked out once per shape (`Fact` in `src/eval/facts.ts`); two of them matter here. A formula this build cannot compute, with a 3-D reference such as `Sheet1:Sheet3!A1` or a reference into another workbook, keeps the value it came with, and holds `#REF!` with none (`Fact.Kept`). An import or a paste writes it with its value (`setFormula`'s `given`, asked by `isGiven`). A call of a function this build lacks, such as `GETPIVOTDATA`, computes to `#NAME?`, but a load that is not computed keeps the file's cached value until something the formula reads changes (`Fact.Lacking`). So an imported file shows and exports Excel's answer. `staysFixed` says which of the two no edit of a value changes again: every kept formula, and a lacking one that reads no cell and no clock, asks nothing about the workbook itself, as `SHEETS` does, and works out no reference as it runs, such as `WEBSERVICE("…")`. The xlsx import counts those cells ([EXPORT.md](EXPORT.md#an-imported-sheet-is-stored-as-computed)), so a function Eigen gains leaves the count by itself.

## A loop is found by computing it, and every cell on it holds `#REF!`

A cell read while it is being computed is on a loop, with every cell between the two. Each of them holds `#REF!`, as Google Sheets shows a circular reference. A loop is found by computing, never by walking a graph, since what a formula reads can depend on values: `=IF(B1,A1,2)` in A1 is a loop only while B1 is TRUE. Being on a loop is a flag on the cells in progress, not a list, so no host gets a list of loops to warn with. A computed load trusts its loops like any value, so a loop from an Excel file, whose cells hold 0, shows `#REF!` once a write reaches it. `src/test/recalc/recalc.test.ts` pins the cases.

## A reference worked out at run time is recorded and followed like a named one

`OFFSET` and `INDIRECT` read cells that no reference in their text names, so the index cannot know them up front. Excel and LibreOffice compute such formulas again at every recalculation, which costs one corpus workbook with 3,744 of them 60 ms on every write. We record instead. When such a formula runs it notes what it resolved, one box per sheet around every area it read there (`src/recalc/records.ts`), and a marking follows the boxes like named references. On that workbook a write none of them reads costs 0.1 ms.

A box can flag more than the formula read, and the formula then computes once more to the same value. A list of areas would be exact, but nothing bounds its size: 20 lifted `OFFSET` formulas take 237 MB as lists and 3.7 MB as boxes.

**A formula that resolves is flagged, or its record covers everything it last resolved.** A formula that ran keeps this by recording. Where none ran, two rules keep it: the first marking after a computed load flags every such formula once, and every structural or sheet edit drops all records and flags them all, since areas move with rows and a rename changes what an `INDIRECT` text names. `src/test/recalc/resolved.test.ts` pins each rule. A function that asks the workbook itself, such as `ISFORMULA` or `SHEETS`, is flagged by every marking, since its answer can change with no value changing. `src/test/functions/gates.test.ts` lists both kinds, so a new one fails it until someone looks.

Accepted: `Records.prune` forgets the rows of a column and keeps the column's empty map, a few bytes until the records are dropped whole.

## The clock moves with every batch of edits

`NOW`, `TODAY`, `RAND` and `RANDBETWEEN` never read the machine. The host hands the engine a clock with each batch it applies, `Engine.setClock(now, seed)`: the author's time as a serial and a whole number the author drew. The next pass computes every clock formula again, and what reads it, as Excel does after any edit. A structural edit does the same, since a draw that moves is drawn again by its new place (`Recalc.edit`). `DATEVALUE` and `TIMEVALUE` count as clock formulas, since a date typed without a year takes the current one.

The n-th draw of a formula is a function of the seed, its sheet's id, its row, its column and n (`Recalc.draw`). No random stream runs from cell to cell, so a draw is the same in whatever order the cells compute, and every reader of one log of batches computes the same numbers itself. Nothing about a clock cell is sent between readers.

A host calls `setClock` once per batch it applies, not for one it refuses, and stores the last clock with the snapshot, the saved copy of the whole workbook, to load with. `src/test/recalc/clock.test.ts` holds the law that every reader ends equal. The cost: a column of 10,000 `RAND()` is one compute of that column per batch on every reader.

## The rows a sheet hides and filters are the host's to say

`SUBTOTAL` and `AGGREGATE` leave out rows the sheet does not show, and only the host knows which those are. It says them per sheet, whole: `Engine.setRowsOut(sheet, hidden, filtered)`, each list as sorted pairs of a first and a last row. A change is followed like a write: the next pass computes again every `SUBTOTAL` and `AGGREGATE` that reads the sheet. Lists equal to the ones the engine holds are no change and cost nothing, so a host may say them after every batch.

The engine never shifts these lists itself. An inserted row does not move them: the host knows whether a new row inside a hidden stretch is hidden, and says the lists again before the next recalc. The engine does count a row edit on such a sheet as a change, so a range is read again even when the lists come back equal.

The sheet workbook says the lists in one place (`Workbook.setRowsOut` in `packages/sheet/src/engine/book/workbook.ts`). While a filter leaves a row out, it counts every hidden row as filtered too, as Excel does for `SUBTOTAL` 1 to 11. `src/test/recalc/rows-out.test.ts` pins the rules.

## A compiled text is asked at cells and computes only itself

A conditional-format rule is one formula asked at hundreds of painted cells per frame, and a paint must not change the workbook. So `Engine.compile(sheet, text)` parses the text once and returns an ask, `(row, column) => value`, that evaluates it as if it sat in that cell. An ask stores nothing: no shape, flag, value or record. A pending cell it reads gives the value it last held. The text does not replace the cell, so where the same text written there would be a loop, the ask reads the cell as it is.

Otherwise an ask answers as a cell with that text would, with the cell's draws and the last batch's clock. It names sheets by id, so a renamed sheet is read under its new name, a removed one is `#REF!` until its id comes back, and an ask on a sheet that is gone throws. An edit rewrites cells, not the host's own text, so a rule's text that a row insert moves is a new text to compile.

## A range that grows down a block is read once per pass

A running total, `=SUM($A$1:A1)` filled down, reads its rows again in every formula, so the block costs the square of its rows: about 300 ms for 20,000 rows. But a computed cell keeps its value until it is written or flagged again, so what one call found still holds for the next. A call whose range has the same top row in every cell, such as `$A$1:A1` or a whole column, takes a carry (`src/eval/carry.ts`): the count, sum, least and most found so far, and the row they end above. The next formula reads only the new rows. A range whose bottom stays put, such as `A1:A$100` filled down, gets no help. Then 20,000 rows take about 6.5 ms.

A sum is a fold from 0 in written order, so going on from a carried sum gives the same bits as adding from the top. A carry is true within one era of the recalc, and every write, structural edit, new clock and change of hidden rows starts a new era (`Recalc.era`). The carry covers any function that walks a range's numbers for a count, a sum, a least or a most (`lookPastCarry` in `src/eval/look.ts`), such as `SUM`, `COUNT`, `COUNTA`, `AVERAGE`, `MAX`, `MIN`, `OR` and those codes of `SUBTOTAL` and `AGGREGATE`. A criterion, as in `COUNTIF($A$1:A2,A2)`, and a function that needs every value, such as `PRODUCT`, still read the whole range ([SHEETS-TODO.md § The new formula engine](SHEETS-TODO.md#the-new-formula-engine)). An ask carries too, on a settled engine, so a rule such as `=$A1>AVERAGE($A$1:$A$100000)` reads its range once per screen. `src/test/eval/carry.test.ts` holds every carried answer equal to the plain one.

## A column compared with one value answers from its index

The column index (`src/store/column-index.ts`) lists, for each value of a column, the rows that hold it. It is true for one version of the column and built at its second ask, so a column asked once pays nothing.

A column compared with one value by `=` or `<>` answers from it too (`src/eval/selection.ts`). The answer is an array of runs, one element per stretch of rows that answer the same, and the code after it reads runs as for any array: `*` lines two up, `MATCH` and `XLOOKUP` search stored elements, `SUM` walks runs. So `INDEX(v,MATCH(1,(A:A=x)*(B:B=y),0))` costs the rows that match, with no idiom recognised. The comparison counts its runs against the formula's work, not every row, so many such comparisons over whole columns stay inside the bound. The index costs about 100 bytes a row where every key is distinct, and 70 ms to build at a million rows. `src/test/eval/selection-law.test.ts` holds the answers equal to a read cell by cell.

## A rank and a count above a value answer from the column's order

`RANK`, `LARGE`, `SMALL`, `MEDIAN` and `COUNTIF(A:A,">"&A1)` each read their whole column, so filled down they cost the square of the rows: 800 `RANK`s over 100,000 rows cost 0.32 s read that way. So the column index also keeps the column's numbers sorted, built at the first ask, and its text keys in order, built at the second. A rank is two halvings, a k-th value a sorted place, and a count with `<`, `<=`, `>`, `>=` or `<>` a place in the order. Then the 800 formulas take a few milliseconds.

It is exact because a comparison at 15 digits only calls near neighbours equal and never reorders them, so the numbers equal to a key are one stretch of the sorted list. A range that is part of a column answers from the column's order less the few cells outside it. A function that takes numbers from a second range, such as `SUMIF`, still reads the cells, as the last bits of a sum depend on the order of its additions. `src/test/eval/order-law.test.ts` holds every answer equal to the same formula in a form the order never takes.

## A structural edit is one transform of stored text

An insert or delete of rows or columns (`Engine.editLines`), a move of a block (`moveCells`) and a new sheet (`addSheets`) each rewrite stored text by one rule (`src/edit/`). Every reference keeps naming the cells it named: an absolute index goes through the edit's map, and an offset becomes the distance between the mapped target and the mapped home cell. The sheet's merges, rules, charts and filter use the same map (`mapIndex` and `mapSpan` in `src/edit/map.ts`). A reference to cells that are all gone becomes `#REF!`.

One edit can take many spans of lines at once, such as the 5,000 rows a filtered delete removes, in one plan. A filled formula depends on its cell only through that cell's line, so the transform cuts a filled block into stretches that come out the same and rewrites each once (`hostClasses` in `src/edit/transform.ts`).

The edit plan (`src/recalc/edit-plan.ts`) works it all out before a cell moves. `EditResult.rewrites` reports every block whose old text an undo cannot derive back, with that text as `lost`, which the host writes back after the inverse edit. So `=SUM(R1C1:R1048576C1)` under five inserted rows is reported though its text did not change: the delete that undoes the insert would end it at row 1,048,571. A removed sheet rewrites nothing: a reference to it reads `#REF!` until its id comes back. A line edit visits every block of its sheet, so a sheet of a million one-cell blocks costs about 0.5 s an edit. Accepted: it takes a sheet where almost every formula has a text of its own, and visiting only the blocks whose references cross the edit needs positions that shift. Reopen if a real file does it.

## An edit that would lose a cell or a formula is refused

Two edits would lose what no inverse edit brings back, and the engine makes neither. Each throws an `EditRefusal` with a `reason`:

- `grid-end`: an insert that would push a cell holding a value or a formula off the grid, as Excel refuses too. A reference to the last line is no content: the insert goes through, and the reference is clamped and reported.
- `too-long`: an edit that would rewrite a formula past 8,192 stored characters, which the next load could not read back. An inserted row can lengthen every offset, and a renamed sheet can turn a name into a longer id. A host cannot cheaply ask beforehand, so it calls the edit and handles the throw.

After a refusal no cell, formula or flag has changed, so the workbook reads the same. The next pass may compute clock formulas and those that resolve a reference again, to the same values.

A throw beat a dry run, which transforms every formula twice, and a result that is either rewrites or a refusal, which every caller would have to tell apart. A block to move must lie on the grid where it is and where it goes, or `moveCells` throws a `RangeError`. So no edit drops a cell.

## No held formula names a held sheet by its name

Stored text can name a sheet by its id, `[id]!R1C1`, or by a typed name, `'Data'!R1C1`. The name form only keeps a reference to a sheet that does not exist. So no formula the engine holds names a sheet it holds by its name. Without that rule `='N'!R1C1` beside a sheet N would read `#REF!` until some rename happened to bind it, so one text could mean two things.

Every formula that enters, by a load, a write or an added sheet, passes `ShapeTable.intern`, which binds each name a sheet has to that sheet's id. When `addSheets` or `renameSheet` gives a sheet a new name, the formulas typed with it are bound and reported in `rewrites`, for undo. So what a host reads back can differ from what it wrote, and the host keeps what it reads back. Where a bound text would pass 8,192 characters, that reference is stored as `#REF!`, so a write or a load never throws for length. A held formula that `addSheets` or `renameSheet` binds past the bound refuses the edit instead ([§ An edit that would lose a cell or a formula is refused](#an-edit-that-would-lose-a-cell-or-a-formula-is-refused)).

Two sheets never share a name. A load, `addSheets` and `renameSheet` throw on a name another sheet has, compared as a formula compares names, by Excel's upper case of each character (`sheetNameKey`). So `Data` beside `data` is refused, since a formula typed with `DATA` would read either. Ids are unique too, and must not hold `[` or `]`, which stored text could not read back; an id from a file or a peer is checked or remapped where it enters.

## The walk of a sheet is a source a load takes

A load reads each sheet through a `SheetSource`, whose `cells` callback the engine calls twice: once to size the columns and once to fill them (`Workbook.read` in `src/store/workbook.ts`). So a host walks its own cells, trusted, and builds no list. Every sheet is placed before any is filled, so a formula may name a sheet after its own. A refused cell, off the grid or not a finite number, throws before the workbook holds any sheet.

`Engine.cells` walks a block the other way through the same callback type, so `cells: (cell) => engine.cells(id, cell)` is a `SheetSource` and an engine built from it holds the same cells. It allocates nothing per cell. A formula still to be computed is reported with its last value, so a host writes `settled()` beside the walk. The sink must not write to the engine while it walks. `nextCell`, `lastCell` and `nextInRow` are the same walk as cursors. `give` copies rows of a column with the texts behind their ids, for the copy of the values the editor's page keeps outside the worker.

Accepted: the cursors trust the host's numbers. A fractional column given to `nextInRow` throws a TypeError, and a fractional row given to `lastCell` comes back as the answer; no caller of ours passes one.

Accepted: an `addSheets` that an edit refuses leaves the errors only its file knew in the workbook's list of carried errors for good, since that list has no sweep. Reopen if a refused add can repeat.

## Number display is numfmt behind its own entry

`numberDisplay(value, format)` (`src/format/number-display.ts`) turns a value into the text a cell shows under an Excel number format. It is the product's one call of numfmt's `format`: cells, chart ticks and the engine's `TEXT` all go through it. A number shows as the 15-digit decimal Excel holds, rounded half away from zero, so `1.005` under `0.00` is `1.01`. A text, a boolean and an error take the format's text section, as in Excel; Google never applies it to an error. A malformed format falls back to General. numfmt gets the engine's day line, which serial number is which date ([§ The day line is Google's](#the-day-line-is-googles-not-excels)), and its patch is in [SHEETS.md § Number display](SHEETS.md#number-display-strings-go-through-numberdisplay).

In a format of three number sections where only the first states a condition, such as `[>100]0;"b"0;"c"0`, Excel keeps the second for numbers below zero and gives the third the rest (measured in Excel for the web). numfmt gives the second all of them and adds a minus, so `withNegativeSection` hands numfmt `[>100]0;[<0]"b"0;"c"0`; the stored and the exported format stay as they are. It reads the sections with numfmt's `tokenize`, about 4 to 6 microseconds a call, which only a format with a condition and two semicolons after it pays. Accepted: `[>0]0;"b"0` shows -5 as `-b5`, where Excel shows `b5`.

## The xlsx dialect is one grammar with a rule for implicit intersection

`src/text/xlsx.ts` reads a file's formula with the A1 parser and a walk that takes out the file's spellings, such as `_xlfn.` prefixes and `_xlfn.SINGLE(x)` for `@x`; the reverse walk and `printXlsx` write it back. A prefix is stripped only for a name in Excel's own list (`src/functions/excel-names.ts`), so a function Microsoft adds after that list survives a round trip.

An Excel without dynamic arrays read one cell of a range wherever one value was wanted, and a plain `<f>` still means that. So the importer calls `intersect` on a plain cell's formula, which puts an `@` where such an Excel read one cell. On export `isLegacy` says whether a plain `<f>` gives the cell in Excel the value it has in Eigen; when it does not, or cannot tell, the formula is written as a dynamic array formula, as Excel 365 writes it ([EXPORT.md](EXPORT.md#a-sheet-export-recalcs-and-xlsx-carries-cells-charts-and-pictures)). Excel's recorded rows decide where a function wants one value when the registry's words cannot, such as `MATCH`'s table, which old Excel read as a reference.

Accepted: an `@` put in at import in front of a function the engine lacks that day stays once that function is built.

## OpenFormula is rewritten to A1 and read by the one parser

`src/text/openformula.ts` reads an ods file's formula by rewriting its text, token by token, to the A1 the parser knows: a reference loses its brackets and dot, a `;` becomes a comma, and a function takes Excel's name. `openFormulaText` hands that text back unparsed, as the importer writes the workbook's names into it before `parseXlsx` reads it ([EXPORT.md](EXPORT.md#an-ods-is-written-and-read-beside-the-xlsx)). A name of one sheet, `'Sheet'.name` in LibreOffice's files and `'Sheet'.$$name` in Excel's, becomes `'Sheet'!name`. The text goes by its prefix, `of:`, `oooc:` or `msoxl:`, and every spelling a program writes is taken in any case: LibreOffice's and Excel's `COM.MICROSOFT.XLOOKUP`, Google's `com.microsoft.xlookup` and a bare `_xlfn.XLOOKUP`. `COM.MICROSOFT.SINGLE(…)` is `@`.

`printOpenFormula` writes the tree back, with a function newer than the standard as `COM.MICROSOFT.<NAME>`. `CEILING` and `FLOOR` take that prefix too, and `FDIST` and `FINV` take other names, since the standard gives those names to other functions. A function Excel 2010 gave a second name, such as `STDEV.S`, is written under its first, `STDEV`, because Excel answers `#NAME?` to `COM.MICROSOFT.STDEV.S`; it reads back as `STDEV`, the same function, since the name in a file can't tell the two apart (`OLDER_NAMES`). One whose arguments changed with its name, such as `NORM.S.DIST`, keeps the prefix. It returns null for what the format has no words for, such as a function no program knows, a defined name or a reference into another file, and the cell then keeps its value. The caller states an array formula's size as one cell, since the engine has no spill and Excel reads a formula without a size as a plain one.

## A table reference becomes a plain range at import

`Sales[[#This Row],[Qty]]` parses as one leaf. The importer calls `resolveTables` (`src/text/tables.ts`) with the file's tables, and each reference becomes the plain range it names, with the `$` marks Excel's own Convert to Range writes. One whose table or column the file lacks stays, evaluates to `#REF!` and is written back as read. Tables are no live feature: a table that grows does not grow the formula's range.

## The text a workbook holds is bounded

The cells of a workbook hold at most 2^26 characters of text together (`MOST_TEXT` in `src/store/workbook.ts`), counted per cell. Without it, a 112 KB file with `REPT("x",32767)` in one cell and a formula copying it into 30,000 more imported as a saved workbook of 983 MB. 2^26 is twice the most text of any file in our corpus.

The store keeps two sums. The host's text, typed or a kept formula's value, is the same on every reader (`Engine.hostText()`); the text a pass computed depends on when a reader computed. A host refuses a batch whose host text would pass the bound ([SHEETS.md](SHEETS.md#the-limits-are-checked-at-the-end-of-a-batch-and-a-write-may-pass-twice-a-limit-midway)), so every reader lands the same batches. A formula whose computed text would take both sums past the bound stores `#CALC!`.

Accepted: past the bound, which formulas are `#CALC!` depends on the order texts were stored in, and a refused formula stays `#CALC!` until something it reads changes, where a fresh load computes it. Whether a batch lands never depends on it. Only a book of about 2^26 characters meets it.

## Excel's limits and bugs are not copied

A standing rule of the project: no code whose only purpose is to copy an Excel limit or bug. The engine accepts more than Excel wherever the meaning is plain, such as a criterion, a lookup key or a number format past 255 characters. It refuses only where accepting would make one formula text mean two things, or cost code of its own. Every such place is a listed difference, since it can make a file Excel refuses. Where Excel's answer is the meaning, as in a function's arithmetic, the engine follows Excel's recorded rows.

## The day line is Google's, not Excel's

A serial is the days since 30 December 1899 in the real calendar, negative before it (`src/values/dates.ts`). So 1900 has no 29 February, as in Google Sheets. From 1 March 1900 on a serial is Excel's, and before it one day less: `DATE(1900,1,1)` is 2 where Excel says 1. A negative number is a date, where Excel has none. Excel's 29 February 1900 is Lotus 1-2-3's bug, and copying it would mean code for a bug in every date function, in number display and in reading typed dates.

## Empty text is 0 in arithmetic

`=""+1` is 1, and `=B1*2` over a `=""` is 0, where Excel says `#VALUE!`. Empty text is also FALSE as a condition. We took this from Google on purpose, since sheets are full of `=IF(x,"",…)` feeding arithmetic. One coercion function holds it (`src/values/coerce.ts`).

## A blank result leaves its cell blank, as in Google Sheets

`=A1` over an empty A1 leaves its cell blank, and so does any formula whose answer is an empty cell, such as a lookup that lands on one. Excel stores 0 there. The cell is blank to every reader: `ISBLANK` is TRUE, `COUNTA` passes it over, and arithmetic reads it as 0.

We took this from Google on purpose. A mirror of an empty cell is then empty, and a mirrored column keeps its source's counts and averages, where Excel users write `=IF(A1="","",A1)` to get that. `src/test/eval/blank-result.test.ts` pins Google's recorded rows. A cell cannot tell a blank result from a formula never computed, which is why [a load says once whether it is computed](#a-load-is-computed-whole-or-not-at-all).

One Excel blank stays: a blank element of a computed array is 0, where Google keeps it blank. So `=IF({1;1;1;1},C1:C4)` over a blank C4 holds 0 in its 4th element.

## Known differences from Excel

Each line is a decided choice. Five more have sections of their own: [the day line](#the-day-line-is-googles-not-excels), [empty text](#empty-text-is-0-in-arithmetic), [blank results](#a-blank-result-leaves-its-cell-blank-as-in-google-sheets), [loops](#a-loop-is-found-by-computing-it-and-every-cell-on-it-holds-ref) and [table references](#a-table-reference-becomes-a-plain-range-at-import). The function-by-function list is `packages/formula/FUNCTIONS.md`.

- A formula that does not parse is stored and shows `#ERROR!`, where Excel refuses the entry.
- No 255-character limit on criteria, lookup keys, `CODE`, `UNICODE`, `REPT`, `HYPERLINK` and number formats.
- `&` and `CONCATENATE` past 32,767 characters are `#VALUE!`, where Excel cuts the text.
- Text lengths count UTF-16 code units, so an emoji is 2 where Excel for the web counts 1 (`src/values/characters.ts`).
- A date text also reads as Google Sheets reads it: a month by name may touch its digits and follow a year of four digits, and the comma after its day may go, so `2026JANUARY1` and `January 1 2026` are dates where Excel refuses them (`readDate` in `src/values/parse-number.ts`). Where a month by name touches its digits or follows its year, the year is four digits as written, so `12Dec3` stays text. As in Google, this holds wherever text is read as a number, such as a criterion of `COUNTIF`, arithmetic on text and `TEXT`.
- A currency text is a number whatever its sign: `$`, `£`, `¥` or one of Unicode's currency block such as `€` and `₹`, before or behind the number, with or without spaces (`readDecorated`). So `="£5"*2` is 10, where Excel reads only its region's own sign. A currency by its letters, such as `5 EUR`, is text.
- A 1×1 array is a single value: `TYPE({"a"})` is 2 where Excel says 64.
- An exact `MATCH` finds what `=` calls equal: over `=0.1+0.2` in D1, `MATCH(0.3,D1,0)` is 1, where Excel answers `#N/A`.
- An approximate search halves the list and assumes it is sorted. On unsorted data Excel walks cell by cell in places and can land elsewhere, but its walk reads every cell of a long run. The 47 rows that differ are `PICKED` in `src/test/functions/search-order.test.ts`.
- `AGGREGATE` with an error cell as `k` answers that error, where Excel answers `#VALUE!`.
- An intersection with a union is `#VALUE!`, where Excel intersects each area.
- On a true tie in the 16th digit, `&""`, `FIXED` and `ROUND` give the exact answer, where Excel can round the other way.
- numfmt shows `h:mm AM/pm` wrong, and shows a negative duration where Excel shows `#######`.
- `LOOKUP` with a result range shorter than its lookup range is `#N/A`, where Excel reads past the range.
- `AGGREGATE` with an even option keeps filtered rows, as Excel documents the options.
- Through an xlsx round trip an unknown function name loses its letter case, a shared formula past the grid's edge is `#REF!` where Excel wraps it, and `TYPE` of a range after import is 64 where Excel says 16.
- No iterative calculation and no manual calculation mode: a loop Excel would iterate holds `#REF!`, and every edit computes what it reaches.

## Tests mirror the source, and laws check what examples cannot

Tests live in `src/test/`, one folder per source folder. Laws with random generators check what no list of examples can. The central one: after any writes, clocks, hidden rows, passes and structural edits, the engine holds the same values as a fresh load of the same cells (`recalc/law.test.ts`, `recalc/edit-law.test.ts`). Others hold that a marking flags exactly what it should (`recalc/marking-law.test.ts`), that `OFFSET` and `INDIRECT` stay right under every edit (`recalc/resolved-law.test.ts`), that every reader of one log ends equal (`recalc/clock.test.ts`), and that the wrapper does what every function's words say (`functions/laws.test.ts`).

The function tests carry Excel's answers as recorded in Excel for the web. A row that differs by a decided pick sits in a pick table with both answers, such as `PICKED` in `functions/search-order.test.ts`. A few older timing tests, such as `functions/products.test.ts`, fail the suite on a quadratic shape; a new one bounds a count or a ratio ([TESTING.md](TESTING.md#a-cost-is-bounded-by-its-output-a-count-or-a-ratio-never-by-milliseconds)). Most laws read a count or a first seed of their own from the environment, named in the law's file.

```sh
cd packages/formula
bun run test                       # the whole suite, each file isolated
bun test ./src/test/functions/lookup.test.ts
EDIT_LAW_SEED=7 EDIT_LAW_COUNT=5000 bun test ./src/test/recalc/edit-law.test.ts   # a long law run
```

## What we could add next

- A formula could spill its array over the cells beside it, with `SORT`, `UNIQUE`, `SEQUENCE` and the other dynamic-array functions ([SHEETS-TODO.md § Arrays and missing functions](SHEETS-TODO.md#arrays-and-missing-functions)).
- `LET` and `LAMBDA` could name values and functions inside a formula.
- The financial, statistical and database functions could join the 231 the engine computes.

## See also

- [SHEETS.md](SHEETS.md), the Sheets app and the workbook that hosts the engine.
- [EXPORT.md](EXPORT.md), the xlsx import and export around the dialect.
- `packages/formula/README.md`, the package's own guide, and `packages/formula/FUNCTIONS.md`, every function it computes.
- [SHEETS-TODO.md § The new formula engine](SHEETS-TODO.md#the-new-formula-engine), the engine's open rows.
