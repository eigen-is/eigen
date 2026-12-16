import { describe, expect, test } from 'bun:test';
import { resourceDataRow } from '../../lib/dav/report-row';

describe('resourceDataRow', () => {
    test('a row that serves a body quotes the etag of the bytes it read, not the listing, and spends the budget', async () => {
        const budget = { left: 100 };
        const row = await resourceDataRow({
            href: '/dav/addressbooks/u1/contacts/a.vcf',
            row: { etag: 'listed', size: 1 },
            contentType: 'text/vcard',
            wantsData: true,
            dataElement: '<CARD:address-data/>',
            dataProp: (text) => `<CARD:address-data>${text}</CARD:address-data>`,
            read: async () => ({ bytes: new TextEncoder().encode('xy'), etag: 'served' }),
            vanished: (href) => `gone ${href}`,
            budget,
        });
        expect(row).toContain('<D:getetag>"served"</D:getetag>');
        expect(row).not.toContain('"listed"');
        expect(row).toContain('<CARD:address-data>xy</CARD:address-data>');
        expect(budget.left).toBe(98);
    });
});
