import { describe, expect, test } from 'bun:test';
import type { NewVectorElement } from '@workspace/lib/vector';
import { parseFill, solidFill } from '@workspace/lib/vector';
import type { OdpParts } from '../../../fixtures/odp';
import { at, graphic, p, readParts } from '../../../fixtures/odp';
import { PIXEL_PNG } from '../../../fixtures/pptx';

const AUTOMATIC = [
    graphic('Red', 'draw:fill="solid" draw:fill-color="#ff0000" draw:stroke="none"'),
    graphic('Bare', 'draw:fill="none" draw:stroke="none"'),
    graphic('Line', 'draw:fill="none" draw:stroke="solid" svg:stroke-width="2pt" svg:stroke-color="#0000ff"'),
    graphic('Head', 'svg:stroke-width="2pt" svg:stroke-color="#0000ff" draw:marker-end="Arrow"'),
].join('');
const COMMON = '<draw:marker draw:name="Arrow" svg:viewBox="0 0 20 30" svg:d="m10 0-10 30h20z"/>';
const BOX = at(100, 50, 200, 100);
// In px, two to a point.
const PLACE = { x: 200, y: 100, width: 400, height: 200, angle: 0 };

function read(shapes: string, parts: OdpParts = {}) {
    const { slides, warnings } = readParts({ shapes, automatic: AUTOMATIC, common: COMMON, ...parts });
    return { elements: slides[0].elements, warnings };
}
const elementsOf = (shapes: string) => read(shapes).elements;
const lossesOf = (shapes: string, parts?: OdpParts) =>
    read(shapes, parts).warnings.map((warning) => ('count' in warning ? `${warning.code} ${warning.count}` : ''));

const custom = (geometry: string, { place = BOX, style = 'Red', text = '' } = {}) =>
    `<draw:custom-shape draw:style-name="${style}" ${place}>${text}<draw:enhanced-geometry ${geometry}</draw:custom-shape>`;
const path = (d: string, attributes = '') =>
    custom(`svg:viewBox="0 0 100 100" draw:type="non-primitive" draw:enhanced-path="${d}" ${attributes}/>`);

describe('a shape Eigen has a kind for is of that kind', () => {
    test.each<[string, string, NewVectorElement]>([
        ['a rectangle', custom('draw:type="rectangle"/>'), { type: 'rectangle', corners: 'straight' }],
        ['a rounded one', custom('draw:type="round-rectangle"/>'), { type: 'rectangle', corners: 'curved' }],
        ['an ellipse', custom('draw:type="ellipse"/>'), { type: 'ellipse' }],
        ['a diamond', custom('draw:type="diamond"/>'), { type: 'diamond', corners: 'straight' }],
        ["PowerPoint's own name", custom('draw:type="ooxml-roundRect"/>'), { type: 'rectangle', corners: 'curved' }],
        [
            'a rectangle nobody named',
            path('M 0 0 L 100 0 L 100 100 L 0 100 Z N'),
            { type: 'rectangle', corners: 'straight' },
        ],
        ['a plain one', `<draw:rect draw:style-name="Red" ${BOX}/>`, { type: 'rectangle', corners: 'straight' }],
        [
            'a plain rounded one',
            `<draw:rect draw:style-name="Red" ${BOX} draw:corner-radius="1cm"/>`,
            { type: 'rectangle', corners: 'curved' },
        ],
        ['a plain ellipse', `<draw:ellipse draw:style-name="Red" ${BOX}/>`, { type: 'ellipse' }],
        [
            // Counted against the clock from three o'clock, where Eigen counts with it.
            'a slice of one',
            `<draw:ellipse draw:style-name="Red" ${BOX} draw:kind="section" draw:start-angle="0" draw:end-angle="90"/>`,
            { type: 'pie', startAngle: 270, sweepAngle: 90 },
        ],
    ])('%s', (_name, shape, kind) => {
        const { elements, warnings } = read(shape);
        expect(elements).toEqual([
            {
                ...PLACE,
                ...kind,
                fill: solidFill('#ff0000'),
                strokeColor: 'transparent',
                ...(elements[0].strokeWidth !== undefined && { strokeWidth: elements[0].strokeWidth }),
                ...(elements[0].strokeStyle !== undefined && { strokeStyle: elements[0].strokeStyle }),
            },
        ]);
        expect(warnings).toEqual([]);
    });
});

describe('any other shape is the path it draws', () => {
    test.each([
        ['a triangle', path('M 50 0 L 100 100 0 100 Z N'), 'M 0.5 0 L 1 1 L 0 1 Z'],
        [
            'a view box that starts elsewhere',
            `${polygon('-10 10 20 20', '-10,10 10,10 0,30')}`,
            'M 0 0 L 1 0 L 0.5 1 Z',
        ],
        [
            'an SVG path in short relative commands',
            `<draw:path draw:style-name="Red" ${BOX} svg:viewBox="0 0 10 10" svg:d="m5 0 5 5h-10z"/>`,
            'M 0.5 0 L 1 0.5 L 0 0.5 Z',
        ],
        [
            'formulas, modifiers and the names of its sides',
            custom(
                'svg:viewBox="0 0 100 100" draw:modifiers="25" draw:enhanced-path="M ?f0 0 L right ?f1 0 bottom Z N"><draw:equation draw:name="f0" draw:formula="$0*2"/><draw:equation draw:name="f1" draw:formula="if(?f0-50,1,max(?f0,80)/2)"/></draw:enhanced-geometry>',
            ).replace('/></draw:custom-shape>', '</draw:custom-shape>'),
            'M 0.5 0 L 1 0.4 L 0 1 Z',
        ],
        ['mirrored', path('M 0 0 L 100 0 0 50 Z N', 'draw:mirror-horizontal="true"'), 'M 1 0.5 L 0 0 L 1 0 Z'],
        [
            "LibreOffice's own copy of a PowerPoint path before the standard one",
            path('M 0 0 L 9 9 N', 'drawooo:enhanced-path="M 0 0 L 100 0 0 100 Z N"'),
            'M 0 0 L 1 0 L 0 1 Z',
        ],
    ])('%s', (_name, shape, d) => {
        const { elements, warnings } = read(shape);
        expect(elements).toMatchObject([{ ...PLACE, type: 'path', path: d, closed: true, fill: solidFill('#ff0000') }]);
        expect(warnings).toEqual([]);
    });

    test('each path in the size the file gives it, before that of the box', () => {
        const d = 'M 0 0 L 200 0 0 50 Z N M 0 0 L 50 0 0 100 Z N';
        const triangle = { path: 'M 0 0 L 1 0 L 0 1 Z' };
        expect(elementsOf(path(d, 'drawooo:sub-view-size="200 50 50 100"'))).toMatchObject([triangle, triangle]);
    });

    function polygon(viewBox: string, points: string) {
        return `<draw:polygon draw:style-name="Red" ${BOX} svg:viewBox="${viewBox}" draw:points="${points}"/>`;
    }

    // Each half an ellipse of the whole box, over its top, from the left to the right.
    test.each([
        ['W', 'W 0 0 100 100 0 50 100 50'],
        ['V, which moves first', 'M 7 7 V 0 0 100 100 0 50 100 50'],
        ['T', 'T 50 50 50 50 180 360'],
        ['U, which moves first', 'M 7 7 U 50 50 50 50 180 360'],
        ['G', 'M 0 50 G 50 50 180 180'],
        ['X, two quarters', 'M 0 50 Y 50 0 X 100 50'],
        ['Y, whose second quarter turns the other way', 'M 0 50 Y 50 0 100 50'],
    ])('an arc by %s', (_name, d) => {
        expect(elementsOf(path(`${d} N`))).toMatchObject([
            { path: 'M 0 0.5 C 0 0.2239 0.2239 0 0.5 0 C 0.7761 0 1 0.2239 1 0.5 Z' },
        ]);
    });

    test.each([
        ['A', 'A 0 0 100 100 0 50 100 50'],
        ['B, which moves first', 'M 7 7 B 0 0 100 100 0 50 100 50'],
    ])('an arc by %s goes against the clock, where W goes with it', (_name, d) => {
        const under = 'M 0 0.5 C 0 0.7761 0.2239 1 0.5 1 C 0.7761 1 1 0.7761 1 0.5 Z';
        expect(elementsOf(path(`${d} N`))).toMatchObject([{ path: under }]);
    });

    test('a curve by Q has one control point', () => {
        expect(elementsOf(path('M 0 100 Q 50 0 100 100 Z N'))).toMatchObject([{ path: 'M 0 1 Q 0.5 0 1 1 Z' }]);
    });

    // Each is where the triangle starts.
    test.each([
        ['abs(-50)', '0.5'],
        ['100*atan(1)/pi', '0.25'],
        ['100*atan2(1,0)/pi', '0.5'],
        ['50+25*cos(pi)', '0.25'],
        ['min(20,80)', '0.2'],
        ['50*sin(pi/2)', '0.5'],
        ['50*tan(pi/4)', '0.5'],
    ])('a formula computes %s', (formula, x) => {
        const equation = `<draw:equation draw:name="f0" draw:formula="${formula}"/></draw:enhanced-geometry>`;
        const d = 'M ?f0 0 L 100 100 0 100 Z N';
        const [shape] = elementsOf(custom(`svg:viewBox="0 0 100 100" draw:enhanced-path="${d}">${equation}`));
        expect(shape).toMatchObject({ path: `M ${x} 0 L 1 1 L 0 1 Z` });
    });

    test('an arc runs between the rays through its two points, on an ellipse too', () => {
        // The ray to the corner of a box twice as wide as high meets the ellipse at its eighth.
        const arcs = ['100 50 100 75', '100 75 0 50'].map((rays) =>
            elementsOf(path(`W 0 25 100 75 ${rays} L 50 50 Z N`)).map((arc) => ('path' in arc ? arc.path : '')),
        );
        const eighth = [0.5 + Math.SQRT1_2 / 2, 0.5 + Math.SQRT1_2 / 4].map((n) => n.toFixed(4)).join(' ');
        expect(arcs).toEqual([
            [expect.stringContaining(` ${eighth} L 0.5 0.5`)],
            [expect.stringMatching(new RegExp(`^M ${eighth} C`))],
        ]);
    });

    test.each([
        ['S', 'M0 5C0 0 5 0 5 5S10 10 10 5', 'M 0 0.5 C 0 0 0.5 0 0.5 0.5 C 0.5 1 1 1 1 0.5'],
        ['T', 'M0 5Q0 0 5 5T10 5', 'M 0 0.5 Q 0 0 0.5 0.5 Q 1 1 1 0.5'],
        ['S after a line, which has nothing to mirror', 'M0 5L5 5S10 10 10 5', 'M 0 0.5 L 0.5 0.5 C 0.5 0.5 1 1 1 0.5'],
    ])('a smooth curve by %s leaves as the last one arrived', (_name, d, drawn) => {
        const shape = `<draw:path draw:style-name="Line" ${BOX} svg:viewBox="0 0 10 10" svg:d="${d}"/>`;
        expect(elementsOf(shape)).toMatchObject([{ path: drawn, closed: false }]);
    });

    test('a drawn path that stays open only strokes', () => {
        const shape = `<draw:path draw:style-name="Red" ${BOX} svg:viewBox="0 0 10 10" svg:d="M0 0L10 0 10 10"/>`;
        expect(elementsOf(shape)).toEqual([]);
    });

    test.each([
        ['a polyline is an open line', 'polyline', 'draw:points="0,0 10,0 10,10"', 'M 0 0 L 1 0 L 1 1'],
        ['an arc in an SVG path is the line to its end', 'path', 'svg:d="M0 5A5 5 0 0 1 10 5"', 'M 0 0.5 L 1 0.5'],
    ])('%s', (_name, name, points, drawn) => {
        const shape = `<draw:${name} draw:style-name="Line" ${BOX} svg:viewBox="0 0 10 10" ${points}/>`;
        expect(elementsOf(shape)).toMatchObject([{ path: drawn, closed: false }]);
    });

    test('corners keep their size where the shape is stretched, and what names a far side follows it', () => {
        const [shape] = elementsOf(
            path(
                'M 0 0 L 100 10 right bottom 10 100 Z N',
                'draw:path-stretchpoint-x="50" draw:path-stretchpoint-y="50"',
            ),
        );
        // Twice as wide as high, so ten units are a twentieth of its width.
        expect(shape).toMatchObject({ path: 'M 0 0 L 1 0.1 L 1 1 L 0.05 1 Z' });
    });

    test('a path that is not filled only draws its line, and one that is not stroked none', () => {
        const lined = (d: string) => custom(`svg:viewBox="0 0 10 10" draw:enhanced-path="${d} N"/>`, { style: 'Line' });
        expect(elementsOf(lined('F M 0 0 L 10 10') + lined('S M 0 0 L 10 0 0 10 Z'))).toMatchObject([
            { path: 'M 0 0 L 1 1', closed: false, strokeColor: '#0000ff' },
        ]);
    });

    test.each([
        ['H', '#990000'],
        ['I', '#cc0000'],
        ['J', '#ff6666'],
        ['K', '#ff3333'],
    ])('two paths of a shape are two elements, the second shaded by %s', (command, color) => {
        const shapes = elementsOf(path(`M 0 0 L 100 0 0 100 Z N ${command} M 100 100 L 100 0 0 100 Z N`));
        expect(shapes.map(({ fill }) => fill)).toEqual([solidFill('#ff0000'), solidFill(color)]);
    });
});

describe('a turned or mirrored shape', () => {
    const half = Math.PI / 6;
    // LibreOffice turns about the corner of the page and then moves, and its angles go against the clock.
    const place = `svg:width="200pt" svg:height="100pt" draw:transform="rotate (${-half}) translate (100pt 50pt)"`;

    test('turns about its center', () => {
        const [shape] = elementsOf(custom('draw:type="rectangle"/>', { place }));
        const [cos, sin] = [Math.cos(half), Math.sin(half)];
        expect(shape.angle).toBeCloseTo(30, 6);
        expect([Number(shape.x) + 200, Number(shape.y) + 100].map((n) => Math.round(n * 1000))).toEqual(
            [200 + 200 * cos - 100 * sin, 100 + 200 * sin + 100 * cos].map((n) => Math.round(n * 1000)),
        );
    });

    test.each([
        ['one way turns the other way', 'draw:mirror-horizontal="true"', 330],
        ['upside down turns half a turn more', 'draw:mirror-vertical="true"', 150],
        ['both ways is half a turn', 'draw:mirror-horizontal="true" draw:mirror-vertical="true"', 210],
    ])('mirrored %s, as LibreOffice draws it', (_name, mirror, angle) => {
        const [shape] = elementsOf(custom(`draw:type="rectangle" ${mirror}/>`, { place }));
        expect(shape.angle).toBeCloseTo(angle, 6);
    });
});

test('a slanted shape keeps its box, and is counted', () => {
    const shape = `<draw:rect draw:style-name="Red" svg:width="200pt" svg:height="100pt" draw:transform="skewX (0.3) translate (100pt 50pt)"/>`;
    expect(elementsOf(shape)).toMatchObject([{ type: 'rectangle', angle: 0 }]);
    expect(lossesOf(shape)).toEqual(['shapes-simplified 1']);
});

test('a mirrored slice is cut from the other side', () => {
    const slice = (transform: string) =>
        `<draw:ellipse draw:style-name="Red" svg:width="200pt" svg:height="100pt" draw:kind="section" draw:start-angle="0" draw:end-angle="60" draw:transform="${transform}"/>`;
    expect(elementsOf(slice('translate (100pt 50pt)') + slice('scale (-1 1) translate (300pt 50pt)'))).toMatchObject([
        { ...PLACE, startAngle: 300, sweepAngle: 60 },
        { ...PLACE, startAngle: 180, sweepAngle: 60 },
    ]);
});

describe('text in a shape', () => {
    test('makes a rectangle that grows with it a text box', () => {
        const automatic = graphic('Grows', 'draw:auto-grow-height="true"') + graphic('Stays', '');
        const rect = (style: string, corners = '') =>
            `<draw:rect draw:style-name="${style}" ${BOX} ${corners}>${p('Hi')}</draw:rect>`;
        const { elements } = read(rect('Grows') + rect('Grows', 'draw:corner-radius="1cm"') + rect('Stays'), {
            automatic,
        });
        expect(elements.map(({ autoFit = false, corners }) => [autoFit, corners])).toEqual([
            [true, 'straight'],
            [true, 'curved'],
            [false, 'straight'],
        ]);
    });

    test('in a frame of no height stands in the least height the box has', () => {
        const place = 'svg:x="100pt" svg:y="50pt" svg:width="200pt"';
        const frame = `<draw:frame draw:style-name="Bare" ${place}><draw:text-box fo:min-height="100pt">${p('Hi')}</draw:text-box></draw:frame>`;
        expect(elementsOf(frame)).toMatchObject([PLACE]);
    });

    test('in a frame is a text box, and an empty frame nothing', () => {
        const frame = (inner: string) =>
            `<draw:frame draw:style-name="Bare" ${BOX}><draw:text-box>${inner}</draw:text-box></draw:frame>`;
        const [box, ...rest] = elementsOf(frame(p('Hi')) + frame(p('')));
        expect(box).toMatchObject({ ...PLACE, type: 'rectangle', autoFit: true, html: '<p>Hi</p>' });
        expect(rest).toEqual([]);
    });

    test.each([
        ['down the page', custom('draw:type="ellipse"/>', { style: 'Down', text: p('Hi') }), 90],
        ['up the page', custom('draw:type="ellipse"/>', { style: 'Up', text: p('Hi') }), 270],
        [
            'against the clock by an angle of its own',
            custom('draw:type="ellipse" draw:text-rotate-angle="90"/>', { text: p('Hi') }),
            270,
        ],
        ['by less than an eighth', custom('draw:type="ellipse" draw:text-rotate-angle="40"/>', { text: p('Hi') }), 0],
    ])('that runs %s turns in its shape', (_name, shape, angle) => {
        const automatic = `${AUTOMATIC}${graphic('Down', 'draw:fill="none" loext:writing-mode="tb-rl"')}${graphic('Up', 'draw:fill="none" loext:writing-mode="bt-lr"')}`;
        const text = read(shape, { automatic }).elements.find((element) => 'html' in element && element.html);
        expect(text).toMatchObject({ html: '<p>Hi</p>', angle });
    });

    test('set along a path is kept as text, and counted', () => {
        const geometry = 'svg:viewBox="0 0 9 9" draw:text-path="true" draw:enhanced-path="M 0 0 L 9 0 0 9 Z N"/>';
        const shape = custom(geometry, { text: p('Wave') });
        expect(elementsOf(shape)).toMatchObject([{ type: 'rectangle', html: '<p>Wave</p>' }]);
        expect(lossesOf(shape)).toEqual(['shapes-simplified 1']);
    });
});

describe('a line', () => {
    const line = (style: string, ends = 'svg:x1="100pt" svg:y1="50pt" svg:x2="300pt" svg:y2="150pt"', name = 'line') =>
        `<draw:${name} draw:style-name="${style}" ${ends}/>`;

    test('is a line, and an arrow where it has a head', () => {
        const place = { ...PLACE, points: '[[0,0],[400,200]]', strokeColor: '#0000ff', strokeWidth: 4 };
        expect(elementsOf(line('Line') + line('Head'))).toMatchObject([
            { ...place, type: 'line' },
            { ...place, type: 'arrow', startArrowhead: 'none', endArrowhead: 'triangle' },
        ]);
    });

    test('that is an arc of an ellipse keeps its head, as a curved arrow', () => {
        const arc = `<draw:ellipse draw:style-name="Head" ${BOX} draw:kind="arc" draw:start-angle="0" draw:end-angle="90"/>`;
        expect(elementsOf(arc)).toMatchObject([{ type: 'arrow', roundness: 'round', endArrowhead: 'triangle' }]);
    });

    test('says its words along it, and a connector across it', () => {
        const said = (name: string) =>
            `<draw:${name} draw:style-name="Line" svg:x1="100pt" svg:y1="50pt" svg:x2="180pt" svg:y2="110pt">${p('Hi')}</draw:${name}>`;
        const box = { type: 'rectangle', autoFit: true, html: '<p>Hi</p>' };
        const [, along, , across] = elementsOf(said('line') + said('connector'));
        // Its middle is the line's.
        expect(along).toMatchObject({ ...box, x: 180, y: 160, width: 200, height: 0 });
        expect(along.angle).toBeCloseTo(36.87, 2);
        expect(across).toMatchObject({ ...box, x: 200, y: 100, width: 160, height: 120, angle: 0 });
    });

    test('of no length, or drawn in nothing, is not there', () => {
        const ends = 'svg:x1="9pt" svg:y1="9pt" svg:x2="9pt" svg:y2="9pt"';
        expect(elementsOf(line('Line', ends) + line('Bare'))).toEqual([]);
    });

    test('a connector runs where the file says, whatever it is attached to', () => {
        // In hundredths of a millimeter, where a point is 35.28.
        const route = 'draw:start-shape="gone" svg:d="M0 0h3528v3528h3528" svg:viewBox="0 0 7056 3528"';
        const ends = 'svg:x1="100pt" svg:y1="50pt" svg:x2="300pt" svg:y2="150pt"';
        const [arrow] = elementsOf(line('Head', `${ends} ${route}`, 'connector'));
        expect(arrow).toMatchObject({ type: 'arrow', elbow: true, endArrowhead: 'triangle' });
        const points: number[][] = JSON.parse(String('points' in arrow ? arrow.points : ''));
        expect(points.map((point) => point.map(Math.round))).toEqual([
            [0, 0],
            [200, 0],
            [200, 200],
            [400, 200],
        ]);
    });

    test('a connector off the slide is not there', () => {
        const ends = 'svg:x1="2000pt" svg:y1="50pt" svg:x2="2100pt" svg:y2="150pt"';
        expect(elementsOf(line('Head', ends, 'connector'))).toEqual([]);
    });

    test('a connector that says no route goes across, over and across', () => {
        const [arrow] = elementsOf(line('Head', undefined, 'connector'));
        expect(arrow).toMatchObject({ points: '[[0,0],[200,0],[200,200],[400,200]]' });
    });
});

describe('groups', () => {
    const rect = `<draw:rect draw:style-name="Red" ${BOX}/>`;

    test('fall apart into their shapes, each where it says it is', () => {
        const elements = elementsOf(`<draw:g><draw:g>${rect}</draw:g><draw:a>${rect}</draw:a></draw:g>`);
        expect(elements).toMatchObject([PLACE, PLACE]);
    });

    test('nested past what any program makes are refused', () => {
        const nested = (depth: number) => `${'<draw:g>'.repeat(depth)}${rect}${'</draw:g>'.repeat(depth)}`;
        expect(elementsOf(nested(32)).length).toBe(1);
        expect(() => elementsOf(nested(33))).toThrow('This presentation is too large to import');
    });
});

describe('a picture', () => {
    const files = [{ name: 'Pictures/a.png', data: PIXEL_PNG }];
    const picture = (href: string, style = 'Bare') =>
        `<draw:frame draw:style-name="${style}" ${BOX}><draw:image xlink:href="${href}"/></draw:frame>`;

    test('is one, stored once however often it is shown', () => {
        const { slides, media, warnings } = readParts({
            shapes: picture('Pictures/a.png').repeat(2),
            automatic: AUTOMATIC,
            files,
        });
        expect(media.map(({ contentType }) => contentType)).toEqual(['image/png']);
        const image = { ...PLACE, type: 'image', mediaName: media[0].name, crop: '', flipH: false, opacity: 100 };
        expect(slides[0].elements).toMatchObject([image, image]);
        expect(warnings).toEqual([]);
    });

    test('shows as much as its style lets through, and stands on its head where the style says so', () => {
        const automatic =
            graphic('Faint', 'draw:image-opacity="40%"') +
            graphic('Over', 'style:mirror="vertical"') +
            graphic('Both', 'style:mirror="horizontal vertical"');
        const shapes = ['Faint', 'Over', 'Both'].map((style) => picture('Pictures/a.png', style)).join('');
        expect(read(shapes, { automatic, files }).elements).toMatchObject([
            { opacity: 40, angle: 0, flipH: false },
            { opacity: 100, angle: 180, flipH: true },
            { opacity: 100, angle: 180, flipH: false },
        ]);
    });

    test('in two formats is the first Eigen reads, and only that one is stored', () => {
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>';
        const both = (first: string) =>
            `<draw:frame draw:style-name="Bare" ${BOX}><draw:image xlink:href="${first}"/><draw:image xlink:href="Pictures/a.png"/></draw:frame>`;
        const typesOf = (first: string) =>
            readParts({ shapes: both(first), files: [...files, { name: 'Pictures/a.svg', data: svg }] }).media.map(
                ({ contentType }) => contentType,
            );
        expect(typesOf('Pictures/a.svg')).toEqual(['image/svg+xml']);
        expect(typesOf('Pictures/a.wmf')).toEqual(['image/png']);
    });

    test.each([
        ['outside the file', 'https://eigen.test/a.png'],
        ['on the server', '/etc/a.png'],
        ['above the file', '../a.png'],
        ['missing', 'Pictures/b.png'],
        ['of a type no browser draws', 'Pictures/a.wmf'],
    ])('%s leaves a box that says so', (_name, href) => {
        const shape = picture(href);
        expect(read(shape, { files }).elements).toMatchObject([{ ...PLACE, html: '<p>Picture not imported</p>' }]);
        expect(lossesOf(shape, { files })).toEqual(['images-dropped 1']);
    });
});

describe('what Eigen has no element for leaves a box that says what was there', () => {
    const frame = (inner: string) => `<draw:frame draw:style-name="Bare" ${BOX}>${inner}</draw:frame>`;
    const image = '<draw:image xlink:href="Pictures/a.png"/>';
    const manifest =
        '<manifest:file-entry manifest:full-path="Object 1/" manifest:media-type="application/vnd.oasis.opendocument.chart"/>';

    test.each([
        ['a table without a picture', frame('<table:table/>'), 'Table not imported', 'tables-dropped 1'],
        [
            "a table with a picture of LibreOffice's own kind",
            frame('<table:table/><draw:image xlink:href="Pictures/a.svm"/>'),
            'Table not imported',
            'tables-dropped 1',
        ],
        ['a chart', frame(`<draw:object xlink:href="./Object 1"/>${image}`), 'Chart not imported', 'charts-dropped 1'],
        [
            'any other object',
            frame(`<draw:object xlink:href="./Object 2"/>${image}`),
            'Embedded object not imported',
            'objects-dropped 1',
        ],
        ['a form field', `<draw:control ${BOX}/>`, 'Object not imported', 'objects-dropped 1'],
    ])('%s', (_name, shape, label, loss) => {
        const parts = { manifest, files: [{ name: 'Pictures/a.svm', data: PIXEL_PNG }] };
        expect(read(shape, parts).elements).toMatchObject([{ ...PLACE, html: `<p>${label}</p>` }]);
        expect(lossesOf(shape, parts)).toEqual([loss]);
    });

    test('but a table that brings a picture of itself is that picture', () => {
        const table = frame(`<table:table/>${image}`);
        const files = [{ name: 'Pictures/a.png', data: PIXEL_PNG }];
        expect(read(table, { files }).elements).toMatchObject([{ ...PLACE, type: 'image' }]);
        expect(lossesOf(table, { files })).toEqual(['tables-simplified 1']);
    });
});

test('a size that is no size, or none at all, is no shape', () => {
    const sizes = ['NaNpt', 'INFpt', '0pt', '-5pt', '5', ''];
    const shapes = sizes.map(
        (size) => `<draw:rect draw:style-name="Red" svg:x="1pt" svg:y="1pt" svg:width="${size}" svg:height="${size}"/>`,
    );
    const { elements, warnings } = read(shapes.join(''));
    expect(elements).toEqual([]);
    expect(warnings).toEqual([]);
});

const GRADIENTS = [
    '<draw:gradient draw:name="linear" draw:style="linear" draw:angle="450" draw:start-color="#112233" draw:end-color="#eeeeee"/>',
    '<draw:gradient draw:name="radial" draw:style="radial" draw:start-color="#112233" draw:end-color="#eeeeee"/>',
].join('');

// The canvas lays a gradient along its box, so one at an angle stands at another in a box that is no square.
test('a gradient keeps its two colors and the angle it is drawn at', () => {
    const automatic = graphic('G', 'draw:fill="gradient" draw:fill-gradient-name="linear" draw:stroke="none"');
    const shapes = [100, 300].map((width) => `<draw:rect draw:style-name="G" ${at(10, 10, width, 100)}/>`).join('');
    const { elements, warnings } = read(shapes, { automatic, common: GRADIENTS });
    const [from, to] = ['#112233', '#eeeeee'];
    expect(elements.map(({ fill }) => parseFill(fill ?? ''))).toEqual([
        { type: 'gradient', from, to, angle: 135, style: 'solid' },
        { type: 'gradient', from, to, angle: 108.435, style: 'solid' },
    ]);
    expect(warnings).toEqual([]);
});

// LibreOffice draws it at one angle on the slide, however its shape is turned or mirrored.
test('a gradient stays where it is on the slide when its shape is turned', () => {
    const automatic = graphic('G', 'draw:fill="gradient" draw:fill-gradient-name="linear" draw:stroke="none"');
    const turned = `draw:style-name="G" svg:width="100pt" svg:height="100pt" draw:transform="rotate (-0.5235988) translate (200pt 200pt)"`;
    const mirrored = ['', 'draw:mirror-horizontal="true"', 'draw:mirror-vertical="true"'].map(
        (mirror) =>
            `<draw:custom-shape ${turned}><draw:enhanced-geometry svg:viewBox="0 0 100 100" ${mirror} draw:type="rectangle"/></draw:custom-shape>`,
    );
    const { elements } = read(`<draw:rect ${turned}/>${mirrored.join('')}`, { automatic, common: GRADIENTS });
    const shown = elements.map(({ fill, angle }) => {
        const paint = parseFill(fill ?? '');
        return 'angle' in paint && Math.round(paint.angle + Number(angle)) % 360;
    });
    expect(shown).toEqual([135, 135, 135, 135]);
});

test('a round gradient, a hatch and a picture inside a shape are simpler or gone, and counted', () => {
    const automatic = [
        graphic('G', 'draw:fill="gradient" draw:fill-gradient-name="radial" draw:stroke="none"'),
        graphic('B', 'draw:fill="bitmap" draw:fill-image-name="b" draw:stroke="solid"'),
    ].join('');
    const common = GRADIENTS;
    const shapes = `<draw:rect draw:style-name="G" ${BOX}/><draw:rect draw:style-name="B" ${BOX}/>`;
    expect(read(shapes, { automatic, common }).elements.map(({ fill }) => parseFill(fill ?? ''))).toMatchObject([
        { type: 'gradient', from: '#112233', to: '#eeeeee' },
        { type: 'solid', color: 'transparent' },
    ]);
    expect(lossesOf(shapes, { automatic, common })).toEqual(['fills-simplified 1', 'images-dropped 1']);
});
