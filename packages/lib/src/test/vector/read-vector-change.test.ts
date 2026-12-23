import { describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { newChartSpecParts, sampleChartSpec } from '../../charts';
import { solidFill } from '../../vector/fill';
import { ELEMENT_FIELDS, ELEMENT_KINDS, VECTOR_STYLE_DEFAULTS } from '../../vector/kinds';
import { readVectorChange, readVectorFromDoc } from '../../vector/read-vector';
import type { NewVectorElement, VectorElement, VectorScene } from '../../vector/types';
import { serializeBinding } from '../../vector/types';
import { writeElementInDoc, writeFrameInDoc } from '../../vector/write-vector';

const UNIT_SQUARE = 'M 0 0 L 1 0 L 1 1 L 0 1 Z';
const boundTo = (id: string) => serializeBinding({ elementId: id, fixedPoint: [0.5, 0.2] });

// A document and the scene kept up to date from its changes alone, as the canvas keeps it.
function watch(doc: Y.Doc) {
    const live = { scene: readVectorFromDoc(doc) };
    const readScene = () => {
        live.scene = readVectorFromDoc(doc);
    };
    doc.getMap('elements').observeDeep((events) => {
        live.scene = readVectorChange(doc, live.scene, events);
    });
    doc.getMap('frames').observeDeep(readScene);
    doc.getMap('meta').observeDeep(readScene);
    return live;
}

function add(doc: Y.Doc, id: string, index: string, fields: NewVectorElement) {
    writeElementInDoc(doc, { frameId: 'f1', ...fields }, index, VECTOR_STYLE_DEFAULTS, id);
}

function set(doc: Y.Doc, id: string, fields: Record<string, unknown>) {
    const element = doc.getMap('elements').get(id);
    if (!(element instanceof Y.Map)) return;
    doc.transact(() => {
        for (const [field, value] of Object.entries(fields)) element.set(field, value);
    });
}

// Two slides of shapes, with an arrow from the first shape to the closed path.
function deck(): Y.Doc {
    const doc = new Y.Doc();
    doc.transact(() => {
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
    test('a change to plain fields reads that element and keeps every other object', () => {
        const doc = deck();
        const live = watch(doc);
        const before = live.scene;
        set(doc, 'box', { x: 40, html: '<p>typed</p>' });
        expect(live.scene).toEqual(readVectorFromDoc(doc));
        expect(byId(live.scene).get('box')).toMatchObject({ x: 40, html: '<p>typed</p>' });
        expectOthersKept(before, live.scene, new Set(['box']));
    });

    test('an edited element keeps the order, frame and bindings the scene repaired', () => {
        const doc = deck();
        set(doc, 'path', { index: 'a0' });
        set(doc, 'arrow', { index: 'a0', frameId: 'gone', endBinding: boundTo('gone') });
        const live = watch(doc);
        const before = live.scene;
        set(doc, 'arrow', { text: 'label' });
        expect(live.scene).toEqual(readVectorFromDoc(doc));
        expect(byId(live.scene).get('arrow')).toMatchObject({ text: 'label', frameId: 'f1', endBinding: '' });
        expectOthersKept(before, live.scene, new Set(['arrow']));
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
        ['a reorder', (doc) => set(doc, 'box', { index: 'a9' })],
        ['two elements that tie in the order', (doc) => set(doc, 'box', { index: 'a1' })],
        ['a move to another slide', (doc) => set(doc, 'box', { frameId: 'f2' })],
        ['a new binding at the start', (doc) => set(doc, 'arrow', { startBinding: boundTo('other') })],
        ['a new binding at the end', (doc) => set(doc, 'arrow', { endBinding: boundTo('gone') })],
        ['a delete', (doc) => doc.getMap('elements').delete('box')],
        ['a deleted slide', (doc) => doc.getMap('frames').delete('f1')],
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

// A small seeded generator, so a failing seed fails again.
function random(seed: number) {
    let state = seed;
    const next = () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return { next, pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] };
}

const SCENE_VALUES: Record<string, readonly unknown[]> = {
    index: ['a0', 'a1', 'a1V', 'a2', 'a3', 'Zz', 'garbage!', '', 4, null],
    frameId: ['f1', 'f2', 'f3', 'gone', '', 3],
    startBinding: [boundTo('e0'), boundTo('e1'), boundTo('e4'), boundTo('gone'), '', '{', 1],
    endBinding: [boundTo('e0'), boundTo('e2'), boundTo('e4'), '', 'null'],
    type: ['rectangle', 'path', 'arrow', 'arrow', 'line', 'freedraw', 'later-kind'],
    id: ['renamed', 5, undefined],
};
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
        const written = Object.keys({ ...SCENE_VALUES, ...SHAPE_VALUES, ...PLAIN_VALUES });
        expect(ELEMENT_FIELDS.filter((field) => !written.includes(field))).toEqual([]);
    });
});

// A random session: two people with undo, whose changes reach each other late and in batches. After every transaction
// in the watched document, its scene must equal a whole read, and a plain edit must keep every other object.
function session(seed: number) {
    const { next, pick } = random(seed);
    const mine = new Y.Doc();
    const peer = new Y.Doc();
    mine.clientID = 1;
    peer.clientID = 2;
    mine.transact(() => {
        writeFrameInDoc(mine, { id: 'f1', index: 'a0' });
        writeFrameInDoc(mine, { id: 'f2', index: 'a1' });
        for (const [i, type] of [...KINDS, ...KINDS].entries()) {
            const extra = type === 'path' ? { path: UNIT_SQUARE, closed: true } : { points: '[[0,0],[50,20]]' };
            add(mine, `e${i}`, `a${i % 9}`, {
                type,
                seed: 1,
                ...extra,
                startBinding: boundTo('e0'),
                endBinding: boundTo('e4'),
            });
        }
    });
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(mine));
    const live = watch(mine);
    const undo = new Y.UndoManager([mine.getMap('elements'), mine.getMap('frames'), mine.getMap('meta')], {
        captureTimeout: 0,
    });
    let added = 0;

    const setRandom = (doc: Y.Doc, values: Record<string, readonly unknown[]>): string => {
        const id = pick([...doc.getMap('elements').keys()]);
        const field = pick(Object.keys(values));
        const element = doc.getMap('elements').get(id);
        if (!(element instanceof Y.Map)) return id;
        const value = pick(values[field]);
        if (value === undefined || next() < 0.05) element.delete(field);
        // A renamed id stays unlike any other, as two elements never share one.
        else element.set(field, value === 'renamed' ? `${id}-renamed` : value);
        return id;
    };
    const structural: readonly ((doc: Y.Doc) => void)[] = [
        ...Array.from({ length: 8 }, () => (doc: Y.Doc) => setRandom(doc, SCENE_VALUES)),
        ...Array.from({ length: 4 }, () => (doc: Y.Doc) => setRandom(doc, SHAPE_VALUES)),
        (doc) => add(doc, `n${doc.clientID}-${added++}`, pick(['a1', 'a5', 'aZ']), { type: pick(KINDS), seed: 1 }),
        (doc) => doc.getMap('elements').delete(pick([...doc.getMap('elements').keys()])),
        // The same key with a new record, as two people who seed one empty deck write.
        (doc) => add(doc, pick(['e0', 'e4', 'e12']), 'a3', { type: pick(KINDS), seed: 1 }),
        (doc) => doc.getMap('elements').set('junk', pick([1, 'text', new Y.Text('t'), new Y.Array(), new Y.Map()])),
        (doc) => writeFrameInDoc(doc, { id: pick(['f1', 'f2', 'f3']), index: pick(['a0', 'a1', 'a2']) }),
        (doc) => doc.getMap('frames').delete(pick(['f1', 'f2', 'f3'])),
        (doc) => doc.getMap('meta').set('slideSize', pick(['4:3', '16:9', 'wide'])),
        // A nested type where a string belongs, and a later edit inside it.
        (doc) => {
            const element = doc.getMap('elements').get(pick([...doc.getMap('elements').keys()]));
            if (!(element instanceof Y.Map)) return;
            const html = element.get('html');
            if (html instanceof Y.Text) html.insert(0, 'x');
            else element.set('html', new Y.Text('nested'));
        },
    ];

    const check = (plain: ReadonlySet<string> | null, before: VectorScene) => {
        const whole = readVectorFromDoc(mine);
        expect(live.scene).toEqual(whole);
        const drawn = (scene: VectorScene) => scene.elements.map((el: VectorElement) => el.id);
        // Only an element that was in the scene can be read alone.
        if (plain && [...plain].every((id) => drawn(before).includes(id))) expectOthersKept(before, live.scene, plain);
    };

    for (let step = 0; step < 120; step++) {
        const before = live.scene;
        const roll = next();
        if (roll < 0.4) {
            const edited = new Set<string>();
            mine.transact(() => {
                for (let i = 0; i <= next() * 3; i++) edited.add(setRandom(mine, PLAIN_VALUES));
            });
            check(edited, before);
        } else if (roll < 0.6) {
            mine.transact(() => {
                pick(structural)(mine);
                while (next() < 0.4) {
                    if (next() < 0.5) setRandom(mine, PLAIN_VALUES);
                    else pick(structural)(mine);
                }
            });
            check(null, before);
        } else if (roll < 0.8) {
            if (next() < 0.6) setRandom(peer, PLAIN_VALUES);
            else pick(structural)(peer);
        } else if (roll < 0.9) {
            if (next() < 0.6) undo.undo();
            else undo.redo();
            check(null, before);
        } else {
            Y.applyUpdate(mine, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(mine)));
            check(null, before);
            Y.applyUpdate(peer, Y.encodeStateAsUpdate(mine, Y.encodeStateVector(peer)));
        }
    }
}

describe('a random session of two people with undo', () => {
    test.each(Array.from({ length: 30 }, (_, i) => i + 1))('seed %d: the scene always equals a whole read', (seed) => {
        session(seed);
    });
});
