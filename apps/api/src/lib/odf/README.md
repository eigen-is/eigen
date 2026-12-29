# odf

odf is the OpenDocument core: what Eigen's readers and writers of odt, ods and odp files have in common. It opens an untrusted package, refuses an encrypted one or one of another type and bounds the work a read may do, resolves what a style says once its parents are counted, and reads and writes the text of a paragraph, what drawings share and charts. It also writes the package around a format's own parts. It returns Eigen's own shapes and plain values, and knows nothing of docs, sheets or slides: a format's reader and writer live in `import/` and `export/` and build on it. The odt, ods and odp readers and writers are its callers.

The zip code, the XML parser and the parse budget are not OpenDocument's own, so they are in `../core`, where the Office core (`../ooxml`) uses them too.

## What it reads and writes

| | Reads | Writes |
|---|---|---|
| Package | `mimetype`, `META-INF/manifest.xml`, any part by its path | `mimetype` first and stored, the manifest, `meta.xml`, `settings.xml`, and the `content.xml`, `styles.xml` and files it is given |
| Styles | Automatic and common styles of any family through their parents to the family's defaults, list levels, markers, dashes and gradients, font faces | Automatic styles, one per look |
| Number formats | A data style and the styles its conditions pick, as one Excel code | A code, as a style per section |
| Text | Spaces, tabs, breaks, spans, links, a run's look, fields the caller fills in | Spaces, tabs and breaks, a run's look, font faces |
| Drawings | Place, size and `draw:transform`, a picture's crop, fill, line and arrowheads | The same, with the markers and dashes a line names |
| Objects | The parts of an object a frame links, by its kind in the manifest | An object's folder with its parts and manifest entries |
| Charts | An object's chart as a `ChartSpec` and a look, or its title and kind where Eigen has none of it | A `ChartSpec` as an object's `content.xml` |

## Layering

Each module imports only from the ones before it.

1. `odf.ts`: the parser of a part, the read's budget, the looks into an element that charge it, namespaces, lengths, counts and style names.
2. `package.ts` opens and writes a package and the objects in it, `styles.ts` resolves the styles of a part, and `style-pool.ts` collects the automatic styles a writer makes.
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
import { odfChild, odfChildren } from './odf';
import { openPackage } from './package';
import { odfStyles } from './styles';
import { readText } from './text';

const bytes = await Bun.file('/tmp/hello.odt').bytes();
const messages = { passwordProtected: 'Remove the password first', tooLarge: 'Too large to import' };
const pkg = openPackage(bytes, ODT_MIME, messages, 1_000_000);
const content = pkg.part('content.xml');
if (!content) throw new Error('no content.xml');
const styles = odfStyles(content, pkg.part('styles.xml'));
const body = odfChild(content, 'office:body');
const flow = body && odfChild(body, 'office:text');
for (const paragraph of flow ? odfChildren(flow, 'text:p') : [])
    console.log(readText(paragraph, styles));
```

```
[
  {
    kind: "text",
    text: "one",
    properties: {
      bold: true,
    },
    spans: [
      [Object ...]
    ],
    link: undefined,
  }
]
[
  {
    kind: "text",
    text: "two  words",
    properties: {
      bold: true,
    },
    spans: [
      [Object ...]
    ],
    link: undefined,
  }
]
```

## Public API

### odf.ts

- `OdfPrefix`, `OdfName`: a prefix the standard uses, and a name under one, such as `text:p`. A file may bind any prefix it likes: names are matched by namespace.
- `odfName(element): string | undefined`, `odfAttr(element, name): string | undefined`, `odfChild(element, name): XmlElement | undefined`, `odfChildren(element, name): XmlElement[]`, `odfElements(element): XmlElement[]`, `odfText(element): string`, and `odfContent(element): (XmlElement | string)[]`, its text and its elements in order. Each charges the read a unit per child or attribute it looks at and per character it hands out, but for `odfName`, as the look that handed out its element did.
- `parseOdf(data): XmlElement | null`: a part, refused as a damaged one where an element has more than 128 attributes. The most on one of 2,582 real files is 54.
- `odfWork: Budget`: the budget of the read under way, for what a reader makes more of than the file holds. `startOdfWork(units, tooLarge)` starts it, which `openPackage` does.
- `namespaceDeclarations(prefixes): string`.
- `firstOf(items, read)`: the first value `read` finds in the items, in their order.
- `readLength(value): number | undefined` and `pt(points): string`: a length in points.
- `readShare(value): number | undefined` and `percentOf(share): string`: a share such as an opacity, from 0 to 1.
- `readBorder(value)`: a side of a border as its width in points, its style as the file names it, and its color.
- `readColor(value, opacity?): string | undefined` and `colorAndOpacity(color, opacity?)`: a color with its opacity in it, as Eigen stores one, and the two apart, as a file states them.
- `readCount(value, most): number`: a repeat, a span or a level, 1 where the file says nothing it can mean and `most` where it says more.
- `styleNameOf(displayName): string`, `displayNameOf(styleName): string`: `Heading 1` and `Heading_20_1`.
- `NUMBER_FORMATS`: the number formats the standard defines. `LIST_LEVELS` and `MAX_TABLE_COLUMNS`: the levels of a list, and the most columns a text document's table is read or written with.

### package.ts

- `openPackage(bytes, mimetype, { passwordProtected, tooLarge }, work): OdfPackage`: `mimetype` is the type the reader takes, a template of it too, and `work` the units the read may spend.
- `OdfPackage`: an `XmlPackage` whose `object(href): OdfObject | undefined` opens the object a `draw:object` links: its `kind`, by the type the manifest gives its folder, its `content()` and its `styles()`, each undefined where it is missing or damaged. None for a kind `OBJECT_TYPES` lacks or a link that leaves the package.
- `addObject(files, kind, content): string`: adds an object's folder, content and styles to the package's objects, and returns the `draw:object` that shows it.
- `packagePath(href): string | undefined`: the file inside the package a link names.
- `odfRoot(local, prefixes, xml): string`: a part's root element. `odfRootStart(local, prefixes)` is its start tag alone, for a part written in pieces. A sheet with formulas declares `of` too, the prefix of their text.
- `writePackage({ mimetype, title, content, styles, settings, view, files }): Uint8Array`: `content` is whole or a function that gives it in pieces. A file that is no picture states its own `type` for the manifest, as does the folder of an object, an entry without data. `settings` are LibreOffice's own compatibility settings. Once a file states one, LibreOffice reads each it leaves out as its first versions behaved, so a writer states all it relies on. `view` is how a program shows the file as it opens it, such as the frozen rows of a sheet or LibreOffice's web view; a setting may hold others, in a list or in a `Map` by names of the file's own.

### styles.ts

- `odfStyles(part, stylesPart, roots?): OdfStyles`: the styles the part's elements name, its own automatic ones first. A number format may also stand among the automatic styles of `styles.xml`, where LibreOffice puts some of the body's, and those come last. `roots` names the common style of a family that a style without a parent builds on, as a spreadsheet's cells have `Default`.
- `OdfStyles`: `chain(family, name): StyleChain`, `listLevel(name, level): XmlElement | undefined`, `outlineLevel(level): XmlElement | undefined`, the numbers of the headings, and `dataStyle(name): XmlElement | undefined`, a number format's. `drawing(kind, name)` is what a style names to draw with, such as a marker, a gradient or a picture, and `bundledFont(name)` the font of Eigen's a font face or a family stands for, or the one of its kind where Eigen knows no such family.
- `StyleChain`: `styles`, a style and its parents, nearest first. `property(group, ...names)` is the first value one of them states, or else what `style:default-style` states for the family. A `text` chain skips those defaults, as a span takes the look of the text around it. `direct.property(…)` asks the automatic style alone, and `named.property(…)` all but that one. `listLevel(level)` is a level of the list a drawing's style holds in itself.
- `lookup(styles): Lookup`: the same questions over some of a chain's styles, for a caller that leaves the others out, as a rule's look leaves out what every cell has.

### style-pool.ts

- `stylePool(mark?): StylePool`: `mark` opens each name, for a pool of `styles.xml` beside the one of `content.xml`. `use(prefix, write)` returns the name of the style `write` gives, the same name for the same look. `xml()` is every style made.

### text.ts

- `readText(paragraph, styles, whiteSpace?, fields?): TextPiece[]`: the paragraph as pieces in order: text with its look, its link and the styles of its spans, one piece until one changes, a break, or an object such as a drawing, which each format reads its own way. White space collapses as the standard says, except in a spreadsheet's cell (`'kept'`), where LibreOffice writes it raw and reads it raw. `fields` is what a field shows here, such as a slide's number, or null for one the reader gets as an object. Any other shows the text it holds, or none where the file hides it.
- `readTextProperties(chain): TextProperties`: what a chain says of a run's look.
- `readTextColor(chain): string | undefined`: the color of a run, or none for the program's own text color.
- `textAlignOf(chain): 'center' | 'right' | 'justify' | null`: the side a paragraph's text stands on in Writer and Impress, none for the left. Calc reads `start` otherwise, so an ods doesn't use it.
- `textXml(text, collapsing): string`, `textPropertiesXml(properties): string`, `fontFacesXml(fonts, files?): string`. `files` are the font files the package carries for a font, by their paths in it.

### data-styles.ts

- `dataStyle(code): ((name) => string) | undefined`: what `use('N', …)` of a style pool takes. None for a code OpenDocument can't say, such as native digits.
- `numberFormat(style, named): string | undefined`: the code of a data style, `named` being `OdfStyles.dataStyle`. None for a style with a part no code has, such as a quarter, or longer than Excel's 255 characters. The caller checks that numfmt can show it.

### drawing.ts

- `placedBox(drawing, size?): Placed | undefined`: the box in points, its angle with the clock, and whether its transform mirrors or skews it. None without a size. `placedPoint(drawing, point)` puts a line's end through the same transform.
- `textTurn(drawing, chain): number`: the quarter turns its text takes over the drawing's own, by a writing mode or an angle.
- `boxAttributes(box): string`: the attributes that place it, with a transform only for one that is turned.
- `readClip(value, natural): ImageCrop | undefined` and `clipAttribute(crop, natural): string`: a crop as shares of the picture and as `fo:clip`, `natural` being `naturalSize` of the picture's bytes.
- `readPictureLook(chain, placed, natural): PictureLook` and `pictureLook(picture, crop, natural)`: the turn, the mirror and the crop of a picture, from a frame's style and transform and as what the frame states. A picture upside down is half a turn of one mirrored across, the one way LibreOffice mirrors.
- `mirroredCrop(crop, flips): ImageCrop`: a crop in a text document's order, which mirrors before it cuts, as Eigen's, which cuts first, and back.
- `imagesXml(names): string`: the `draw:image` elements of a frame, best first.
- `graphic(chain, ...names): string | undefined`: a property of a drawing's style. `readFill(property, styles): ReadFill` and `fillAttributes(color, opacity?): string`. A gradient gives its two ends and its CSS angle beside its first color, a hatch its kind and its first color, and a bitmap the `draw:fill-image` that links its picture. `gradientAttributes(common, gradient, opacity?)` names a gradient whose definition it puts in the pool of the common styles.
- `readStroke(chain, styles, fallback): OdfStroke | undefined`, `readArrowhead(chain, styles, end): Arrowhead`, and `strokeAttributes(stroke, opacity?, ends?): string`, whose markers and dashes `strokeResourcesXml()` defines in `styles.xml`.
- `rectangleCorners(geometry): 'straight' | 'curved' | undefined`: whether a `draw:enhanced-geometry` is a rectangle, by its name or its path, and which corners it has. `roundRectangleXml(size, radius): string` writes a rounded one.
- `plainFrameStyle(pool, extra?): string`: the style of a frame around something that paints itself.

### odf-chart.ts

- `readOdfChart(object, data, ptPerPx)`: the spec's `parts`, its `look` and whether it draws simpler than the file, or the title and kind of a chart Eigen can't draw. None when the object is damaged. `data` is `'table'` for the numbers a chart keeps, or `{ ranges }`, which gives a sheet's id by its name.

### odf-chart-writer.ts

- `writeChart(spec, { look, frame, ranges?, shown? }): string`: the object's `content.xml`. `ranges` gives the name a sheet is written under, and `shown` what range data shows, whose first series a pie's slices are.
- `isChartSimplified(spec, look, layer?): boolean`: whether the object draws it plainer than Eigen, for the caller to count.

## Safety model for untrusted files

`openPackage` starts one budget for the whole read, and every look into an element through this folder charges it: `odfAttr`, `odfChild` and the rest, a name's length each time a style, a list or a drawing is looked up by it, a style's chain and properties, a paragraph's text and a chart. So a reader needs no thought for an element it visits again, a long value or a style that many paragraphs name: past the budget the file is refused with a 413. What remains the author's is what grows past what those calls hand out: a repeat or a span the file states as a number (give `readCount` its bound, and charge the copies before making them, to `odfWork` or to the format's own output budget), a long value handed on many times or gone through many times, such as a map of the reader's own keyed by a name of the file's, and work on two values at once, such as each frame against each line before it.

A biome rule keeps the parser and the finders of `core/xml` out of the OpenDocument readers, as those bound and charge nothing. One unit is about 20 to 45 ns, so a format's cap is a bound on time: `MAX_ODT_WORK`, `MAX_ODS_WORK` and `MAX_ODP_WORK` stand in each format's reader, about two to three times what its largest real file spends.

- The budget is the module's own and not a parameter, since a parameter can be left out. A read is synchronous, so two reads never share one. Outside a read, as in a test, nothing is bounded until `startOdfWork`.
- The zip and the XML have the guards of `../core`: entry count, declared size, checksum, no DOCTYPE, a depth cap, a cap on an element's attributes, and one budget for all parts of a package, which bounds the parse. `odfWork` starts where the parse ends, so a reader that parses a part itself, as the ods reader does with its rows, bounds that itself.
- The manifest is read for encryption before any content is parsed.
- `packagePath` returns nothing for a link that leaves the package, so nothing is ever fetched and no path climbs out.
- An object's reader gets its parts and not the package, so an object inside an object is never opened. Each part is parsed once however many frames show it, but read for each frame, and charged for each.
- A style chain keeps the answer to each question, since most paragraphs of a real file ask the same of a few styles: without it the largest odt spends two and a half times as much. A chain is charged 125 units when it is made, for the memory it keeps: a file may hold a million styles. A chain holds 32 styles at most, so a loop ends.

## What belongs here

- A fact of the standard or a habit of a program, such as the ways LibreOffice and Office turn a text, moves here once a second format meets it. Before you read an attribute in one format, search the other two readers for it.
- An exception of one program that only one format meets stays in that format, with its reason.
- What Eigen can't hold is counted where it is dropped, so in the format's reader: a function here says what the file holds and counts nothing.

## What it does not do

- It reads no encrypted file, no flat XML file (`.fodt`) and no macros.
- It doesn't read a conditional style or a style's percentage lengths.
- It holds no page layouts, master pages, header or footer styles, and of the shape geometries only the rectangles. Formulas are `@workspace/formula/text`'s.

## Tests

The tests live in `apps/api/src/test/odf/`, a file per module. Run them from `apps/api`:

```
bun test --preload ./src/test/preload.ts ./src/test/odf
```

`apps/api/src/test/fixtures/odf.ts` builds a file part by part, for the odt reader's tests too; `ods.ts` and `odp.ts` beside it build the others. `odf-work.ts` counts the units a read spends and runs part of a reader within a few.

## Further reading

- [EXPORT.md](../../../../../docs/EXPORT.md): the odt, ods and odp readers and writers.
- [ooxml/README.md](../ooxml/README.md): the same for the Office formats.
- [DOCUMENT-TRANSFORMS.md](../../../../../docs/DOCUMENT-TRANSFORMS.md): the transform process and the package's parse budget.
