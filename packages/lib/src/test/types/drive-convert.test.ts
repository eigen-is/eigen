import { expect, test } from 'bun:test';
import type { ConvertTarget, ImportFormat } from '../../types/drive-convert';
import { convertSourceFormat, isConvertSource, wrongFormatMessage } from '../../types/drive-convert';

const MATCHES: [string, ConvertTarget, ImportFormat | undefined][] = [
    ['Report.docx', 'eigendoc', 'docx'],
    ['Report.ODT', 'eigendoc', 'odt'],
    ['Report.odt', 'eigensheets', undefined],
    ['Budget.XLSX', 'eigensheets', 'xlsx'],
    ['Budget.ods', 'eigensheets', 'ods'],
    ['Pitch.v2.Pptx', 'eigenslides', 'pptx'],
    ['Pitch.odp', 'eigenslides', 'odp'],
    ['Report.docx', 'eigensheets', undefined],
    ['Report.docx.zip', 'eigendoc', undefined],
    ['Pitch.pptm', 'eigenslides', undefined],
    ['reportdocx', 'eigendoc', undefined],
];

test.each(MATCHES)('%s as a source for %s is read as %p', (name, target, format) => {
    expect(convertSourceFormat(name, target)).toBe(format);
    expect(isConvertSource(name, target)).toBe(format !== undefined);
});

test('a refusal names the formats the document type reads', () => {
    expect(wrongFormatMessage('eigendoc', 'imported into')).toBe('Only .docx and .odt files can be imported into Docs');
    expect(wrongFormatMessage('eigensheets', 'converted to')).toBe(
        'Only .xlsx and .ods files can be converted to Sheets',
    );
    expect(wrongFormatMessage('eigenslides', 'converted to')).toBe(
        'Only .pptx and .odp files can be converted to Slides',
    );
});
