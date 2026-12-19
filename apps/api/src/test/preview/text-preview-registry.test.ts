import { describe, expect, test } from 'bun:test';
import { getTextPreviewMode } from '@workspace/lib/constants';

describe('getTextPreviewMode', () => {
    test('eigen-doc MIME types map to their own modes', () => {
        expect(getTextPreviewMode('application/eigendoc', 'x')).toBe('eigendoc');
        expect(getTextPreviewMode('application/eigenslides', 'x')).toBe('eigenslides');
        expect(getTextPreviewMode('application/eigensheets', 'x')).toBe('eigensheets');
        expect(getTextPreviewMode('application/eigenstickies', 'x')).toBe('eigenstickies');
    });

    test('markdown and plaintext take precedence over code', () => {
        expect(getTextPreviewMode('text/markdown', 'a.md')).toBe('markdown');
        expect(getTextPreviewMode('', 'a.md')).toBe('markdown');
        expect(getTextPreviewMode('text/plain', 'a.txt')).toBe('plaintext');
        expect(getTextPreviewMode('', 'a.txt')).toBe('plaintext');
    });

    test('code extensions preview as code', () => {
        expect(getTextPreviewMode('', 'app.ts')).toBe('code');
        expect(getTextPreviewMode('', 'data.csv')).toBe('code');
        expect(getTextPreviewMode('', 'query.graphql')).toBe('code');
    });

    test('any text/* MIME falls through to code (the prefix catch-all)', () => {
        expect(getTextPreviewMode('text/x-anything', 'unknown.xyz')).toBe('code');
    });

    test('non-text binary types have no text preview', () => {
        expect(getTextPreviewMode('image/png', 'photo.png')).toBeNull();
    });

    test('eigenvector is a text preview — the compositor renders an HTML body', () => {
        expect(getTextPreviewMode('application/eigenvector', 'drawing.eigenvector')).toBe('eigenvector');
    });
});
