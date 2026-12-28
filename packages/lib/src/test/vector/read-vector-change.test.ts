import { describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { newChartSpecParts, sampleChartSpec } from '../../charts';
import { solidFill } from '../../vector/fill';
import { ELEMENT_FIELDS, ELEMENT_KINDS, VECTOR_STYLE_DEFAULTS } from '../../vector/kinds';
import { readFramesChange, readVectorChange, readVectorFromDoc } from '../../vector/read-vector';
import type { NewVectorElement, VectorScene } from '../../vector/types';
import { serializeBinding } from '../../vector/types';
import { writeElementInDoc, writeFrameInDoc } from '../../vector/write-vector';

const UNIT_SQUARE = 'M 0 0 L 1 0 L 1 1 L 0 1 Z';
const boundTo = (id: string) => serializeBinding({ elementId: id, fixedPoint: [0.5, 0.2] });

// A document and the scene kept up to date from its changes alone, as the canvas keeps it.
function watch(doc: Y.Doc) {
    const live = { scene: readVectorFromDoc(doc) };
    doc.getMap('elements').observeDeep((events) => {
        live.scene = readVectorChange(doc, live.scene, events);
    });
    doc.getMap('frames').observeDeep((events) => {
        live.scene = readFramesChange(doc, live.scene, events);
    });
    doc.getMap('meta').observeDeep(() => {
        live.scene = readVectorFromDoc(doc);
    });
    return live;
}

function add(doc: Y.Doc, id: string, index: string, fields: NewVectorElement) {
    writeElementInDoc(doc, { frameId: 'f1', ...fields }, index, VECTOR_STYLE_DEFAULTS, id);
}

function set(doc: Y.Doc, id: string, fields: Record<string, unknown>, root = 'elements') {
    const record = doc.getMap(root).get(id);
    if (!(record instanceof Y.Map)) return;
    doc.transact(() => {
        for (const [field, value] of Object.entries(fields)) record.set(field, value);
    });
}

const setFrame = (doc: Y.Doc, id: string, fields: Record<string, unknown>) => set(doc, id, fields, 'frames');

// Two slides of an upright page with shapes on them, and an arrow from the first shape to the closed path.
function deck(): Y.Doc {
    const doc = new Y.Doc();
    doc.transact(() => {
        doc.getMap('meta').set('slideWidth', 540);
        doc.getMap('meta').set('slideHeight', 960);
        writeFrameInDoc(doc, { id: 'f1', index: 'a0' });
        writeFrameInDoc(doc, { id: 'f2', index: 'a1' });
        add(doc, 'box', 'a0', { type: 'rectangle', width: 100, height: 50 });
        add(doc, 'path', 'a1', { type: 'path', path: UNIT_SQUARE, closed: true, width: 40, height: 40 });
        add(doc, 'arrow', 'a2', {
            type: 'arrow',
            points: '[[0,0],[50,0]]',
            startBinding: boundTo('box'),
            endBinding: boundTo('path'),
        });
        add(doc, 'stroke', 'a3', {
            type: 'freedraw',
            points: '[[0,0],[5,5],[9,2]]',
            startBinding: boundTo('gone'),
        });
        add(doc, 'other', 'a4', { type: 'ellipse', frameId: 'f2', width: 30, height: 30 });
    });
    return doc;
}

const byId = (scene: VectorScene) => new Map(scene.elements.map((el) => [el.id, el]));

function expectOthersKept(before: VectorScene, after: VectorScene, edited: ReadonlySet<string>) {
    const old = byId(before);
    expect(after.elements.filter((el) => !edited.has(el.id) && old.get(el.id) !== el).map((el) => el.id)).toEqual([]);
}

describe('readVectorChange', () => {
    test('a change to plain fields reads those elements and keeps every other object', () => {
        const doc = deck();
        const live = watch(doc);
        const before = live.scene;
        doc.transact(() => {
            set(doc, 'box', { x: 40, html: '<p>typed</p>' });
            set(doc, 'other', { x: 40 });
        });
        expect(live.scene).toEqual(readVectorFromDoc(doc));
        expect(byId(live.scene).get('box')).toMatchObject({ x: 40, html: '<p>typed</p>' });
        expectOthersKept(before, live.scene, new Set(['box', 'other']));
    });

    test("a change to a slide's own fields keeps every element's object", () => {
        const doc = deck();
        const live = watch(doc);
        const before = live.scene;
        doc.transact(() => {
            setFrame(doc, 'f2', { notes: '<p>said</p>', background: solidFill('#123456'), name: 'Two' });
            set(doc, 'box', { x: 40 });
        });
        expect(live.scene).toEqual(readVectorFromDoc(doc));
        expect(live.scene.frames[1]).toMatchObject({ notes: '<p>said</p>', name: 'Two' });
        expectOthersKept(before, live.scene, new Set(['box']));
    });

    test('an edited element keeps the order, frame and bindings the scene repaired', () => {
        const doc = deck();
        set(doc, 'path', { index: 'a0' });
        set(doc, 'arrow', {
            index: 'garbage!',
            frameId: 'gone',
            startBinding: boundTo('gone'),
            endBinding: boundTo('gone'),
        });
        const live = watch(doc);
        const before = live.scene;
        set(doc, 'arrow', { text: 'label' });
        expect(live.scene).toEqual(readVectorFromDoc(doc));
        expect(byId(live.scene).get('arrow')).toMatchObject({ text: 'label', frameId: 'f1', endBinding: '' });
        expectOthersKept(before, live.scene, new Set(['arrow']));
    });

    test('an arrow with repaired bindings changes between straight and elbow', () => {
        const doc = deck();
        const pins =
            '{"segments":[{"index":2,"start":[40,0],"end":[40,30]}],"startIsSpecial":false,"endIsSpecial":false}';
        const points = '[[0,0],[40,0],[40,30],[90,30]]';
        set(doc, 'arrow', { angle: 45, points, fixedSegments: pins, startBinding: boundTo('gone') });
        const live = watch(doc);
        for (const elbow of [true, false]) {
            set(doc, 'arrow', { elbow });
            expect(live.scene).toEqual(readVectorFromDoc(doc));
            expect(byId(live.scene).get('arrow')).toMatchObject({
                angle: elbow ? 0 : 45,
                fixedSegments: elbow ? pins : '',
                startBinding: '',
            });
        }
    });

    // Each row is a change to one element that also changes how another reads, or whether it is there at all.
    test.each<[string, (doc: Y.Doc) => void]>([
        ['a path that opens lets go of its arrow', (doc) => set(doc, 'path', { closed: false })],
        ['a path a peer broke leaves the scene', (doc) => set(doc, 'path', { path: 'broken' })],
        ['a shape that becomes a line lets go of its arrow', (doc) => set(doc, 'box', { type: 'freedraw' })],
        [
            'a stroke that becomes an arrow has no binding to a missing shape',
            (doc) => set(doc, 'stroke', { type: 'arrow' }),
        ],
        ['an element without an id leaves the scene', (doc) => set(doc, 'box', { id: 7 })],
        ['an element that takes another id lets go of its arrow', (doc) => set(doc, 'box', { id: 'renamed' })],
        ['a reorder', (doc) => set(doc, 'box', { index: 'a9' })],
        ['two elements that tie in the order', (doc) => set(doc, 'box', { index: 'a1' })],
        ['a move to another slide', (doc) => set(doc, 'box', { frameId: 'f2' })],
        ['a new binding at the start', (doc) => set(doc, 'arrow', { startBinding: boundTo('other') })],
        ['a new binding at the end', (doc) => set(doc, 'arrow', { endBinding: boundTo('gone') })],
        ['a delete', (doc) => doc.getMap('elements').delete('box')],
        ['a deleted slide', (doc) => doc.getMap('frames').delete('f1')],
        ['a slide that takes another id', (doc) => setFrame(doc, 'f1', { id: 'renamed' })],
        [
            'a slide that becomes the first, where an element without a slide goes',
            (doc) => {
                set(doc, 'box', { frameId: 'gone' });
                setFrame(doc, 'f2', { index: 'Zz' });
            },
        ],
        [
            'new notes and a new page in one change',
            (doc) =>
                doc.transact(() => {
                    setFrame(doc, 'f1', { notes: '<p>said</p>' });
                    doc.getMap('meta').set('slideHeight', 720);
                }),
        ],
        [
            'an edit and a delete of one element in one change',
            (doc) =>
                doc.transact(() => {
                    set(doc, 'box', { x: 9 });
                    doc.getMap('elements').delete('box');
                }),
        ],
        [
            'an edit of one element beside a delete of another',
            (doc) =>
                doc.transact(() => {
                    set(doc, 'other', { x: 9 });
                    doc.getMap('elements').delete('path');
                }),
        ],
    ])('%s: the scene equals a whole read', (_, change) => {
        const doc = deck();
        const live = watch(doc);
        const before = live.scene;
        change(doc);
        expect(live.scene).toEqual(readVectorFromDoc(doc));
        expect(live.scene).not.toEqual(before);
    });

    test('a change inside a map nested in an element is no change of that element', () => {
        const doc = deck();
        const nested = new Y.Map<unknown>([
            ['id', 'box'],
            ['type', 'rectangle'],
        ]);
        set(doc, 'box', { x: 500, forged: nested });
        const live = watch(doc);
        nested.set('x', 7);
        expect(live.scene).toEqual(readVectorFromDoc(doc));
    });

    test('an element a peer broke comes back once its field is valid again', () => {
        const doc = deck();
        set(doc, 'path', { path: 'broken' });
        const live = watch(doc);
        expect(byId(live.scene).has('path')).toBe(false);
        set(doc, 'path', { path: UNIT_SQUARE });
        expect(live.scene).toEqual(readVectorFromDoc(doc));
        expect(byId(live.scene).has('path')).toBe(true);
    });
});

const SCENE_FIELDS = ['index', 'frameId', 'startBinding', 'endBinding', 'type', 'id'];
// These can add or drop an element, or change whether an arrow may bind to it.
const SHAPE_VALUES: Record<string, readonly unknown[]> = {
    closed: [true, false, 'yes'],
    path: [UNIT_SQUARE, 'M 0 0 L 1 1', 'broken', 8],
    points: ['[[0,0],[9,9]]', '[]', '{', '[[0,0],[40,0],[40,30],[90,30]]', false],
};
const PLAIN_VALUES: Record<string, readonly unknown[]> = {
    x: [0, 12.5, -80, Number.NaN, 1e12, '5'],
    y: [0, 7, -30, null],
    width: [0, 10, 200, -4],
    height: [0, 10, 200, -4],
    angle: [0, 45, 725],
    commentCardIds: ['["c1"]', '', '['],
    opacity: [0, 50, 900, null],
    strokeColor: ['#ff0000', 'transparent', 'url(#x)'],
    strokeWidth: [0, 4, -1],
    strokeStyle: ['solid', 'dashed', 'dotted', 'wavy'],
    roughness: [0, 2, 99],
    seed: [1, 7, 0],
    fill: [solidFill('#00ff00'), solidFill('transparent'), '{'],
    corners: ['straight', 'curved', 'round', 1],
    html: ['<p>one</p>', '<p>two</p>', '', '<script>x</script>', '<p>open', 12],
    fontFamily: ['Inter', 'Excalifont', 'a;b'],
    fontSize: [12, 40, 1e9],
    fontWeight: ['normal', 'bold', 700],
    fontStyle: ['normal', 'italic', ''],
    textDecoration: ['none', 'underline', 'blink'],
    textAlign: ['left', 'right', 'middle'],
    verticalAlign: ['top', 'bottom', 'middle'],
    color: ['#0000ff', 'red'],
    letterSpacing: [0, 3, 1e6],
    lineHeight: [1, 2, 0],
    padding: [0, 20, -5],
    autoFit: [true, false],
    startAngle: [0, 90, 400],
    sweepAngle: [90, 360, 0],
    ...Object.fromEntries(
        Object.entries(newChartSpecParts(sampleChartSpec('column'))).map(([key, part]) => [key, [part, '{']]),
    ),
    axisColor: ['#888888', 'red'],
    axisWidth: [0, 3, -1],
    axisStyle: ['solid', 'dashed', 'wavy'],
    seriesFillStyle: ['none', 'hachure', 'dots'],
    seriesStrokeWidth: [0, 3, -1],
    mediaName: ['a.png', '', 3],
    objectFit: ['fill', 'cover', 'crop'],
    crop: ['0.1 0 0.25 0', '-0.5 0 0 0', '', '1e-1 0 0 0', 3],
    flipH: [true, false, 1],
    flipV: [true, false, 1],
    roundness: ['sharp', 'round', 'bent'],
    pressures: ['[0.5,0.7]', '', '['],
    simulatePressure: [true, false, 'yes'],
    startArrowhead: ['none', 'arrow', 'star'],
    endArrowhead: ['none', 'triangle', 'star'],
    elbow: [true, false],
    fixedSegments: ['{"segments":[{"index":2,"start":[40,0],"end":[40,30]}]}', '', '['],
    text: ['label', 'two\nlines', ''],
    labelWidth: [0, 40, 1e9],
    aNewerField: [1, 2],
};
const KINDS = Object.values(ELEMENT_KINDS).map((kind) => kind.type);

// One element of every kind, and an arrow bound to each.
function everyKind(): Y.Doc {
    const doc = new Y.Doc();
    doc.transact(() => {
        writeFrameInDoc(doc, { id: 'f1', index: 'a0' });
        for (const [i, type] of KINDS.entries()) {
            const line = '[[0,0],[50,20]]';
            add(doc, type, `a${i}`, { type, seed: 1, path: UNIT_SQUARE, closed: true, points: line });
            add(doc, `to-${type}`, `b0${i + 1}`, { type: 'arrow', points: line, endBinding: boundTo(type) });
        }
    });
    return doc;
}

describe('a change to one field of any kind of element', () => {
    test.each(Object.entries({ ...SHAPE_VALUES, ...PLAIN_VALUES }))(
        '%s: the scene equals a whole read',
        (field, values) => {
            const doc = everyKind();
            const live = watch(doc);
            for (const type of KINDS) {
                for (const value of values) {
                    set(doc, type, { [field]: value });
                    expect(live.scene).toEqual(readVectorFromDoc(doc));
                }
            }
        },
    );

    test('the values cover every stored field', () => {
        const written = [...SCENE_FIELDS, ...Object.keys({ ...SHAPE_VALUES, ...PLAIN_VALUES })];
        expect(ELEMENT_FIELDS.filter((field) => !written.includes(field))).toEqual([]);
    });
});
