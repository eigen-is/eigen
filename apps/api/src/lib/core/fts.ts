// Turns the words a person typed into a query SQLite's full-text search takes. Every search of an index runs its text
// through here, such as the search of mail, of Drive and of a document's comments.

// FTS5 reads punctuation as operators, so each word is quoted, and it finds every word it starts: 'q3 budget!' becomes
// '"q3"* "budget"*'. NFC keeps a letter and its accent one character, as the split would cut between them.
export function sanitizeFtsQuery(text: string): string {
    return text
        .normalize('NFC')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .split(' ')
        .filter((token) => token.length > 0)
        .map((token) => `"${token}"*`)
        .join(' ');
}
