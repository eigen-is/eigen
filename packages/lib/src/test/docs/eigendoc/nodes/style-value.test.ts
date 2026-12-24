// Yjs hands a stored attribute to renderHTML without a parse, so what a peer wrote lands in the inline style. The styles
// are read as the schema writes them, as happy-dom drops a color it doesn't know, such as an oklch().
import { describe, expect, test } from 'bun:test';
import { getAttributesFromExtensions, getRenderedAttributes, getSchema } from '@tiptap/core';
import { getDocExtensions } from '../../../../docs/eigendoc';

const extensions = getDocExtensions();
const schema = getSchema(extensions);
const attributes = getAttributesFromExtensions(extensions);

function rendered(type: string, name: string, value: unknown): Record<string, unknown> {
    const attrs = { [name]: value };
    const stored = schema.marks[type]?.create(attrs) ?? schema.nodes[type].create(attrs);
    return getRenderedAttributes(stored, attributes);
}

const COLORS = ['#ff0000', 'yellow', 'rgb(1, 2, 3)', 'oklch(0.7 0.1 200)', 'var(--primary)', 'red !important'];
const STACK = 'Georgia, "Times New Roman", serif';
const LINE_HEIGHT = 'line-height: calc(var(--line-spacing) * 1.21)';
const HOSTILE = 'red;position:fixed;inset:0;z-index:9999';

describe.each([
    ['textStyle', 'color', COLORS, (value: string) => `color: ${value}`],
    ['highlight', 'color', COLORS, (value: string) => `background-color: ${value}; color: inherit`],
    ['textStyle', 'fontFamily', [STACK], (value: string) => `font-family: ${value}; ${LINE_HEIGHT}`],
    ['paragraph', 'textAlign', ['center', 'justify'], (value: string) => `text-align: ${value}`],
    ['heading', 'textAlign', ['center', 'justify'], (value: string) => `text-align: ${value}`],
    ['title', 'textAlign', ['center', 'justify'], (value: string) => `text-align: ${value}`],
    ['subtitle', 'textAlign', ['center', 'justify'], (value: string) => `text-align: ${value}`],
    ['tableCell', 'align', ['center', 'right'], (value: string) => `text-align: ${value}`],
    ['tableHeader', 'align', ['center', 'right'], (value: string) => `text-align: ${value}`],
])("a %s's stored %s", (type, name, values, style) => {
    test('draws as it is', () => {
        expect(values.map((value) => rendered(type, name, value)['style'])).toEqual(values.map(style));
    });

    // A list holds no `;` of its own, and the style would join it back into the string.
    test.each([
        ['a string', HOSTILE],
        ['a list', [HOSTILE]],
    ])('draws nothing as %s that ends its declaration', (_case, value) => {
        expect(rendered(type, name, value)).toEqual(rendered(type, name, null));
    });
});
