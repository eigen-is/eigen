import { describe, expect, test } from 'bun:test';
import { exactNameMatch } from '../../types/search';

describe('exactNameMatch', () => {
    test.each<[string, string, ReturnType<typeof exactNameMatch>]>([
        ['Meeting.txt', 'meeting', 'exact-stem'],
        ['Meeting.txt', ' MEETING.TXT ', 'exact'],
        ['Meeting.eigendoc', 'meeting', 'exact'],
        ['Meeting.eigendoc', 'meeting.eigendoc', 'exact'],
        ['Meeting', 'meeting', 'exact'],
        ['Meeting.txt.bak', 'meeting.txt', 'exact-stem'],
        ['archive.tar.gz', 'archive.tar', 'exact-stem'],
        ['archive.tar.gz', 'archive', null],
        ['Überblick.txt'.normalize('NFD'), 'überblick', 'exact-stem'],
        ['Résumé.pdf', 'resume', 'exact-stem'],
        ['Resume.pdf', 'résumé'.normalize('NFD'), 'exact-stem'],
        ['Q4_Budget (final).xlsx', 'q4 budget final', 'exact-stem'],
        ['C++.txt', 'c', 'exact-stem'],
        ['Meeting notes.txt', 'meeting', null],
        ['Dr. Jansen', 'dr', null],
        ['Plan 1.2', 'plan 1', null],
        ['Backup.7z', 'backup', 'exact-stem'],
        ['!!!', '???', null],
        ['バス.txt', 'パス', null],
        ['мой.txt', 'мои', null],
        ['हो.txt', 'है', null],
        ['バス.txt'.normalize('NFD'), 'バス', 'exact-stem'],
        ['Kế hoạch.docx', 'ke hoach', 'exact-stem'],
    ])('%s for the query %s is %p', (name, query, exact) => {
        expect(exactNameMatch(name, query)).toBe(exact);
    });
});
