// The cell that squares a table is one Yjs item in every tab, so each tab, whatever its build, has to write the same
// bytes for it. When this goes red, raise CELL_VERSION before pinning the new bytes: the id then names a new item.
import { afterEach, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';

installHappyDom();

const Y = await import('yjs');
const { createDocUndoManager } = await import('../../../../components/docs/page-setup');
const { destroyDocEditors, mountDocEditor } = await import('../../../fixtures/doc-editor');

afterEach(destroyDocEditors);

function row(...texts: string[]) {
    const tableRow = new Y.XmlElement('tableRow');
    const cells = texts.map((text) => {
        const cell = new Y.XmlElement('tableCell');
        const paragraph = new Y.XmlElement('paragraph');
        paragraph.insert(0, [new Y.XmlText(text)]);
        cell.insert(0, [paragraph]);
        return cell;
    });
    tableRow.insert(0, cells);
    return tableRow;
}

test('the cell that squares a table is the same bytes in every build', () => {
    const doc = new Y.Doc();
    doc.clientID = 1;
    const table = new Y.XmlElement('table');
    table.insert(0, [row('a', 'b'), row('c', 'd'), row('e')]);
    doc.getXmlFragment('default').insert(0, [table, new Y.XmlElement('paragraph')]);
    const editor = mountDocEditor(doc, { undoManager: createDocUndoManager(doc), cardIds: () => new Set() });
    const updates: string[] = [];
    doc.on('update', (update: Uint8Array) => updates.push(Buffer.from(update).toString('hex')));

    editor.commands.setTextSelection(5);

    expect(updates[0]).toBe(
        '0102d9ffda84c7a4cc0b0087011403097461626c6543656c6c0700d9ffda84c7a4cc0b00030970617261677261706800',
    );
});
