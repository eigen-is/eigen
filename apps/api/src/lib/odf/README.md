# odf

odf is the OpenDocument core: what Eigen's readers and writers of odt, ods and odp files have in common. It opens an untrusted package and refuses an encrypted one or one of another type, resolves what a style says once its parents are counted, and reads and writes the text of a paragraph, what drawings share and charts. It also writes the package around a format's own parts. It returns Eigen's own shapes and plain values, and knows nothing of docs, sheets or slides: a format's reader and writer live in `import/` and `export/` and build on it. The odt, ods and odp readers and writers are its callers.

The zip code, the XML parser and the parse budget are not OpenDocument's own, so they are in `../core`, where the Office core (`../ooxml`) uses them too.

## What it reads and writes

| | Reads | Writes |
|---|---|---|
| Package | `mimetype`, `META-INF/manifest.xml`, any part by its path | `mimetype` first and stored, the manifest, `meta.xml`, `settings.xml`, and the `content.xml`, `styles.xml` and files it is given |
| Styles | Automatic and common styles of any family through their parents to the family's defaults, list levels, markers, dashes and gradients, font faces | Automatic styles, one per look |
| Number formats | A data style and the styles its conditions pick, as one Excel code | A code, as a style per section |
| Text | Spaces, tabs, breaks, spans, links, a run's look, fields the caller fills in | Spaces, tabs and breaks, a run's look, font faces |
| Drawings | Place, size and `draw:transform`, a picture's crop, fill, line and arrowheads | The same, with the markers and dashes a line names |
| Charts | An object's chart as a `ChartSpec` and a look, or its title and kind where Eigen has none of it | A `ChartSpec` as an object's `content.xml` |

## Layering

Each module imports only from the ones before it.

1. `odf.ts`: namespaces, element and attribute names with their usual prefix, lengths, counts and style names.
2. `package.ts` opens and writes a package, `styles.ts` resolves the styles of a part, and `style-pool.ts` collects the automatic styles a writer makes.
3. `drawing.ts`: where a drawing lies and how it is painted, both ways, on what `styles.ts` resolves. `text.ts`: a paragraph's text and its look, both ways. `data-styles.ts`: number formats, both ways, on the tokens `@workspace/formula/format` gives.
4. `odf-chart.ts` reads a chart, on what `../charts` makes of any file's chart, and `odf-chart-writer.ts` writes one with the reader's tables of names.

## Quick start

Each example runs as written from this folder: save it anywhere and run `bun -e "$(cat example.ts)"` with this folder as the working directory. The output is pasted from real runs.

### Write a package

```ts
import { ODT_MIME } from '@workspace/lib/constants/mime';
import { odfRoot, writePackage } from './package';
import { stylePool } from './style-pool';
import { textPropertiesXml, textXml } from './text';

const styles = stylePool();
const bold = () =>
    styles.use('T', (name) => `<style:style style:name="${name}" style:family="text">${textPropertiesXml({ bold: true })}</style:style>`);
const body = ['one', 'two  words'].map((text) => `<text:p><text:span text:style-name="${bold()}">${textXml(text, true)}</text:span></text:p>`);
const bytes = writePackage({
    mimetype: ODT_MIME,
    title: 'Hello',
    content: odfRoot(
        'document-content',
        ['office', 'style', 'fo', 'text'],
        `<office:automatic-styles>${styles.xml()}</office:automatic-styles><office:body><office:text>${body.join('')}</office:text></office:body>`,
    ),
    styles: odfRoot('document-styles', ['office'], '<office:styles/>'),
    settings: {},
    files: [],
});
console.log(body.join('\n'));
await Bun.write('/tmp/hello.odt', bytes);
```

```
<text:p><text:span text:style-name="T1">one</text:span></text:p>
<text:p><text:span text:style-name="T1">two <text:s text:c="1"/>words</text:span></text:p>
```

### Read it back

```ts
import { ODT_MIME } from '@workspace/lib/constants/mime';
import { budget } from '../core/budget';
import { odfChild, odfChildren } from './odf';
import { openPackage } from './package';
import { odfStyles } from './styles';
import { readText } from './text';

const bytes = await Bun.file('/tmp/hello.odt').bytes();
const pkg = openPackage(bytes, ODT_MIME, { passwordProtected: 'Remove the password first', tooLarge: 'Too large to import' });
const content = pkg.part('content.xml');
if (!content) throw new Error('no content.xml');
const styles = odfStyles(content, pkg.part('styles.xml'));
const body = odfChild(content, 'office:body');
const flow = body && odfChild(body, 'office:text');
for (const paragraph of flow ? odfChildren(flow, 'text:p') : [])
    console.log(readText(paragraph, styles, budget(1000, 'Too much text')));
```

```
[
  {
    kind: "text",
    text: "one",
    properties: {
      bold: true,
    },
    link: undefined,
  }
]
[
  {
    kind: "text",
    text: "two ",
    properties: {
      bold: true,
    },
    link: undefined,
  }, {
    kind: "text",
    text: " ",
    properties: {
      bold: true,
    },
    link: undefined,
  }, {
    kind: "text",
    text: "words",
    properties: {
      bold: true,
    },
    link: undefined,
  }
]
```

## Public API

### odf.ts

- `OdfPrefix`, `OdfName`: a prefix the standard uses, and a name under one, such as `text:p`. A file may bind any prefix it likes: names are matched by namespace.
- `odfName(element): string | undefined`, `odfAttr(element, name): string | undefined`, `odfLongAttr(element, name): string | undefined`, `odfChild(element, name): XmlElement | undefined`, `odfChildren(element, name): XmlElement[]`.
- `parseOdf(data): XmlElement | null`: a part's XML. `openPackage` parses with it, and so must a reader that takes a part apart itself.
- `elementWork(element): number`: what visiting the element costs a read's budget, where a character costs 1.
- `namespaceDeclarations(prefixes): string`.
- `readLength(value): number | undefined` and `pt(points): string`: a length in points.
- `readShare(value): number | undefined` and `percentOf(share): string`: a share such as an opacity, from 0 to 1.
- `readColor(value, opacity?): string | undefined` and `colorAndOpacity(color, opacity?)`: a color with its opacity in it, as Eigen stores one, and the two apart, as a file states them.
- `readCount(value): number`: a repeat, a span or a level, 1 where the file says nothing it can mean. It has no upper bound: the caller charges it.
- `styleNameOf(displayName): string`, `displayNameOf(styleName): string`: `Heading 1` and `Heading_20_1`.
- `NUMBER_FORMATS`: the number formats the standard defines.

### package.ts

- `openPackage(bytes, mimetype, { passwordProtected, tooLarge }): XmlPackage`: `mimetype` is the type the reader takes. A template of it is taken too.
- `packagePath(href): string | undefined`: the file inside the package a link names.
- `odfRoot(local, prefixes, xml): string`: a part's root element. `odfRootStart(local, prefixes)` is its start tag alone, for a part written in pieces. A sheet with formulas declares `of` too, the prefix of their text.
- `writePackage({ mimetype, title, content, styles, settings, files }): Uint8Array`: `content` is whole or a function that gives it in pieces. A file that is no picture states its own `type` for the manifest, as does the folder of an object, an entry without data. `settings` are LibreOffice's own compatibility settings. Once a file states one, LibreOffice reads each it leaves out as its first versions behaved, so a writer states all it relies on.

### styles.ts

- `odfStyles(part, stylesPart): OdfStyles`: the styles the part's elements name, its own automatic ones first.
- `OdfStyles`: `chain(family, name): StyleChain`, `listLevel(name, level): XmlElement | undefined` and `dataStyle(name): XmlElement | undefined`, a number format's. `drawing(kind, name)` is a marker, a dash, a gradient or a hatch a style names, and `bundledFont(name)` the font of Eigen's a font face or a family stands for.
- `StyleChain`: `styles`, a style and its parents, nearest first. `property(group, ...names)` is the first value one of them states, or else what `style:default-style` states for the family. A `text` chain skips those defaults, as a span takes the look of the text around it. `direct.property(…)` asks the automatic style alone. `listLevel(level)` is a level of the list a drawing's style holds in itself.

### style-pool.ts

- `stylePool(): StylePool`: `use(prefix, write)` returns the name of the style `write` gives, the same name for the same look. `xml()` is every style made.

### text.ts

- `readText(paragraph, styles, work, whiteSpace?, fields?): TextPiece[]`: the paragraph as pieces in order: text with its look and link, a break, or an object such as a drawing, which each format reads its own way. White space collapses as the standard says, except in a spreadsheet's cell (`'kept'`), where LibreOffice writes it raw and reads it raw. `fields` is what a field shows here, such as a slide's number; any other shows the text it holds.
- `readTextProperties(chain): TextProperties`: what a chain says of a run's look.
- `readTextColor(chain): string | undefined`: the color of a run as `#RRGGBB`, or none for the program's own text color.
- `textXml(text, collapsing): string`, `textPropertiesXml(properties): string`, `fontFacesXml(fonts): string`.

### data-styles.ts

- `dataStyle(code): ((name) => string) | undefined`: what `use('N', …)` of a style pool takes. None for a code OpenDocument can't say, such as native digits.
- `numberFormats(named): (style) => string | undefined`: the code of a data style, `named` being `OdfStyles.dataStyle`. Each style is read once. None for a style with a part no code has, such as a quarter, or longer than Excel's 255 characters. The caller checks that numfmt can show it.

### drawing.ts

- `placedBox(drawing, size?): Placed | undefined`: the box in points, its angle with the clock, and whether its transform mirrors or skews it. None without a size. `placedPoint(drawing, point)` puts a line's end through the same transform.
- `boxAttributes(box): string`: the attributes that place it, with a transform only for one that is turned.
- `readClip(value, natural): ImageCrop | undefined` and `clipAttribute(crop, natural): string`: a crop as shares of the picture and as `fo:clip`, `natural` being `naturalSize` of the picture's bytes.
- `imagesXml(names): string`: the `draw:image` elements of a frame, best first.
- `readFill(property, styles): ReadFill` and `fillAttributes(color, opacity?): string`. A gradient or a hatch gives its kind and its first color.
- `readStroke(chain, styles, fallback): OdfStroke | undefined`, `readArrowhead(chain, styles, end): Arrowhead`, and `strokeAttributes(stroke, opacity?, ends?): string`, whose markers and dashes `strokeResourcesXml()` defines in `styles.xml`.
- `plainFrameStyle(pool, extra?): string`: the style of a frame around something that paints itself.

### odf-chart.ts

- `odfCharts(pkg, { data, work }): OdfCharts`: the charts of one file. `data` is `'table'` for the numbers a chart keeps, or `{ ranges }`, which gives a sheet's id by its name. `work` is the budget a chart spends its cost from.
- `OdfCharts`: `isChart(href)` tells a chart from any other object. `read(href, ptPerPx)` gives its spec's `parts`, its `look` and whether it draws simpler than the file, or the title and kind of a chart Eigen can't draw. None when the object is missing or damaged, or costs more than `work` has left.

### odf-chart-writer.ts

- `writeChart(spec, { look, frame, ranges?, shown? }): string`: the object's `content.xml`. `ranges` gives the name a sheet is written under, and `shown` what range data shows, whose first series a pie's slices are.
- `isChartSimplified(spec, look, layer?): boolean`: whether the object draws it plainer than Eigen, for the caller to count.

## Safety model for untrusted files

- The zip and the XML have the guards of `../core`: entry count, declared size, checksum, no DOCTYPE, a depth cap, and one budget for all parts of a package.
- The manifest is read for encryption before any content is parsed.
- `packagePath` returns nothing for a link that leaves the package, so nothing is ever fetched and no path climbs out.
- An element of more than 256 attributes refuses its part, as a damaged one is, in `parseOdf`. A lookup goes through an element's attributes, and a dash or a gradient is looked into again by every line and shape that names it. The most in 2,559 real files is 54.
- `readText` charges the caller's budget for every element and character before it is read, and for the spaces of a `text:s` before they are made. A reader that visits elements more than once, such as a master's on each slide, charges `elementWork` for each visit.
- A chart is read once however many frames show it, and only the widths in its look are worked out for each. Before that it spends its cost: the work and the text of the whole object, what its repeats make and its table once for every series. The read builds no more. A reader charges each frame's copy as it does any other output. An object inside an object is never opened.
- `odfAttr` reads a value past 1,024 characters as absent, since a value of megabytes is legal XML in a file of a few KB and a style's is read again wherever it is worn. In 2,591 real files no value is over 432 characters but formulas, links, texts, conditions, cell ranges and the points, paths and path sizes of a shape. A reader asks `odfLongAttr` for those, once an element.
- A style is linked to the one it builds on, and keeps the answer to each question it was asked. So one huge parent, or a chain of thousands, is searched once a question however many styles build on it, and a loop reads as what the styles in it say. `StyleChain.styles` lists 32 at most, and a reader that goes through them itself asks each style once too, as `odsLooks` does.

## What it does not do

- It reads no encrypted file, no flat XML file (`.fodt`) and no macros.
- It doesn't read a conditional style or a style's percentage lengths.
- It holds no page layouts, master pages, header or footer styles or shape geometries. Formulas are `@workspace/formula/text`'s.

## Tests

The tests live in `apps/api/src/test/odf/`, a file per module. Run them from `apps/api`:

```
bun test --preload ./src/test/preload.ts ./src/test/odf
```

`apps/api/src/test/fixtures/odf.ts` builds a file part by part, for the odt reader's tests too; `ods.ts` and `odp.ts` beside it build the others.

## Further reading

- [EXPORT.md](../../../../../docs/EXPORT.md): the odt, ods and odp readers and writers.
- [ooxml/README.md](../ooxml/README.md): the same for the Office formats.
- [DOCUMENT-TRANSFORMS.md](../../../../../docs/DOCUMENT-TRANSFORMS.md): the transform process and the package's parse budget.
