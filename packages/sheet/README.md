# @workspace/sheet

Spreadsheet engine + React UI for [Eigen](../../README.md). Powers
`apps/sheets/`.

## Origin

This package is a heavily modified, type-tightened, modernized fork of
[**fortune-sheet**](https://github.com/ruilisi/fortune-sheet) — a
TypeScript spreadsheet library by Suzhou Ruilisi Technology Co., Ltd —
which itself originated as a TypeScript/React rewrite of
[**Luckysheet**](https://github.com/dream-num/Luckysheet) by Mengshukeji
(dream-num). Luckysheet was archived in October 2025 in favour of its
successor [Univer](https://github.com/dream-num/univer); fortune-sheet
remains actively maintained at the time of writing.

The fork was vendored into this monorepo on 2026-03-10 (commit
`84a57a06`), at which point the external `@fortune-sheet/core` dependency
was removed and the code became internal. The package is now treated as
**owned code** — remaining work is tracked in
[`docs/SHEETS-TODO.md`](../../docs/SHEETS-TODO.md).

## How it is built

- Formulas are computed by [`@workspace/formula`](../formula/README.md)
  ([FORMULA.md](../../docs/FORMULA.md)); this package has no parser or
  evaluator of its own. Only `src/engine/book/` imports the engine's root.
- The shapes a workbook is made of (ops, cell records, looks, rule
  records, the snapshot codec) live in `@workspace/lib/sheets`, so the
  editor and the API share one type chain.
- An editor's workbook lives in a worker; the tab's `Session`
  (`src/state/session.ts`) keeps the copy the grid paints, and every edit
  is one batch of ops ([SHEETS.md](../../docs/SHEETS.md#an-edit-goes-through-one-door)).
- English-only UI, [es-toolkit](https://github.com/toss/es-toolkit) in
  place of lodash, biome across the package, shadcn for the chrome.

## Architecture

| Subpath             | Role                                                                                                                                                              |
|---------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `src/engine/book/`  | The headless workbook: the formula engine plus everything else a sheet holds. Applies ops, loads and writes snapshots, and runs the tab's log and undo in the worker. |
| `src/engine/`       | With `book/`, the half the API imports as `@workspace/sheet/engine`: A1 notation, formats, conditional formats and charts. No DOM, **no imports from `state/`**.      |
| `src/state/`        | The tab's `Session` and Context, the writers that turn a gesture into one batch (`state/writers/`), events, and the canvas render (`state/render/`).                  |
| `src/components/`   | React UI: `Workbook`, `Sheet`, `MenuBar`, `SheetOverlay`, `FxEditor`, `SheetTab`, `ContextMenu`, `DataValidation` (a cell's drop-down list and hint card), `RulesPanel`, `FloatingObjects` and dialogs. |
| `src/hooks/`        | Shared React hooks (`useFormulaAutocomplete`, …).                                                                                                                   |
| `src/index.ts`      | Package entry: re-exports `Workbook` and the public surface.                                                                                                        |

For component / canvas / overlay / z-index layering see
[`RENDERING.md`](./RENDERING.md). For broader sheets-domain architecture
(storage, BE replay, Yjs ops, headless engine) see
[`../../docs/SHEETS.md`](../../docs/SHEETS.md).

## License

This package is distributed under the [MIT License](../../LICENSE.txt)
along with the rest of the Eigen monorepo
(© 2026 Reinder Nijhoff).

It contains code originally derived from two upstream MIT-licensed
projects whose copyright notices are reproduced below per the MIT
License.

### fortune-sheet

```
The MIT License (MIT)

Copyright (c) 2022 Suzhou Ruilisi Technology Co., Ltd

Permission is hereby granted, free of charge, to any person obtaining a
copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be included
in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

### Luckysheet

```
MIT License

Copyright (c) 2020-present, Mengshukeji

Permission is hereby granted, free of charge, to any person obtaining a
copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be included
in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```
