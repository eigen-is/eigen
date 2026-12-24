// A folder name the server would refuse says why under the field, and one it takes says nothing.
import { expect, test } from 'bun:test';
import { FIELD_MESSAGES, mailboxNameProblem } from '../../validation';

test.each<[string, string | false]>([
    ['Projects', false],
    ['Ärger', false],
    ['R&D', false],
    ['a~b', false],
    ['', FIELD_MESSAGES.nameMissing],
    ['a.b', "A folder name can't contain . or /"],
    ['a/b', "A folder name can't contain . or /"],
    ['~a', "A folder name can't start with ~"],
    ['a\tb', "A folder name can't contain control characters"],
    ['a\u007fb', "A folder name can't contain control characters"],
    ['a\u0085b', "A folder name can't contain control characters"],
    ['inbox', 'This name is taken by a standard folder'],
    ['Trash', 'This name is taken by a standard folder'],
    ['junk', 'This name is taken by a standard folder'],
    ['spam', 'This name is taken by a standard folder'],
    ['Spam', 'This name is taken by a standard folder'],
    ['Spam reports', false],
])('%p', (name, problem) => {
    expect(mailboxNameProblem(name)).toBe(problem);
});
