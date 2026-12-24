// The rule a stored value passes before a doc draws it in an inline style. A collaborator can write any value into a
// doc, and one that holds a `;` would add declarations of its own, such as a position that lays its text over the whole
// app. The schema wraps TipTap's attributes that write their value into a style as it is, such as a text color or an
// alignment. An attribute with one stored form of its own, such as a cell's border, has a stricter reader.

import type { Attribute, GlobalAttributes } from '@tiptap/core';
import { mapValues } from 'es-toolkit';

// Only a `;` ends a declaration, so every other string, such as an oklch() or a var(), draws as it is.
export function isStyleValue(value: unknown): value is string {
    return typeof value === 'string' && !value.includes(';');
}

export function styleAttributes(attributes: Record<string, Attribute | undefined> = {}): Record<string, Attribute> {
    return mapValues(attributes, (attribute, name) => ({
        ...attribute,
        renderHTML: (stored: Record<string, unknown>) =>
            isStyleValue(stored[name]) ? (attribute?.renderHTML?.(stored) ?? {}) : {},
    }));
}

export function globalStyleAttributes(groups: GlobalAttributes = []): GlobalAttributes {
    return groups.map((group) => ({ ...group, attributes: styleAttributes(group.attributes) }));
}
