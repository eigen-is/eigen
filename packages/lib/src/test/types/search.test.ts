import { describe, expect, test } from 'bun:test';
import { isExactName } from '../../types/search';

describe('isExactName', () => {
    test.each<[string, string, boolean]>([
        ['Meeting.txt', 'meeting', true],
        ['Meeting.txt', ' MEETING.TXT ', true],
        ['Meeting.eigendoc', 'meeting', true],
        ['Meeting', 'meeting', true],
        ['archive.tar.gz', 'archive.tar', true],
        ['archive.tar.gz', 'archive', false],
        ['Überblick.txt'.normalize('NFD'), 'überblick', true],
        ['Résumé.pdf', 'resume', true],
        ['Resume.pdf', 'résumé'.normalize('NFD'), true],
        ['Q4_Budget (final).xlsx', 'q4 budget final', true],
        ['C++.txt', 'c', true],
        ['Meeting notes.txt', 'meeting', false],
        ['Dr. Jansen', 'dr', false],
        ['Plan 1.2', 'plan 1', false],
        ['Backup.7z', 'backup', true],
        ['!!!', '???', false],
        ['バス.txt', 'パス', false],
        ['мой.txt', 'мои', false],
        ['हो.txt', 'है', false],
        ['バス.txt'.normalize('NFD'), 'バス', true],
        ['Kế hoạch.docx', 'ke hoach', true],
    ])('%s for the query %s is %p', (name, query, exact) => {
        expect(isExactName(name, query)).toBe(exact);
    });
});
