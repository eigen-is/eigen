// Editing a formula as text: functionHTMLGenerate colors its references, numbers and strings as spans, and
// handleFormulaInput takes each input in the cell editor or the formula bar over into the other one, rebuilds the
// spans with the caret put back, and updates the reference highlights on the grid. The helpers here also read the token
// at the caret, for the function suggestions and the hint of the function the caret is in.

import { escapeHtml } from '@workspace/lib/html';
import { formulaOperators, iscelldata } from '../../engine/formula-utils';
import type { Context } from '../context';
import { editedCellLook } from './cell';
import { rangeColor } from './color';
import { selectionTextOffsets, selectTextOffsets } from './cursor';
import { createRangeHighlight } from './formula-range';
import type { FormulaFunctionEntry } from './function-list';
import { FUNCTION_LIST, FUNCTIONS_BY_NAME } from './function-list';
import { replaceEditorText } from './inline-string';
import {
    formulaHints,
    resetFunctionHTMLIndex,
    resetRangeIndexes,
    setFunctionHTMLIndex,
    setRangeIndexes,
} from './range-picker';

// Text that is no formula is escaped too: the bar shows a stored formula that never parsed without its =.
export function functionHTMLGenerate(text: string) {
    if (!text.startsWith('=')) return escapeHtml(text);

    resetFunctionHTMLIndex();

    return `<span dir="auto" class="sheet-formula-text-color">=</span>${functionHTML(text)}`;
}

function functionHTML(text: string): string {
    const chars = (text.startsWith('=') ? text.slice(1) : text).split('');
    let word = '';
    let html = '';
    let quoted = false;
    let inString = false;
    let braces = 0;

    for (let i = 0; i < chars.length; i += 1) {
        const char = chars[i];
        const splits = !quoted && !inString && braces === 0;

        if (char === '(' && splits) {
            if (word !== '') html += `<span dir="auto" class="sheet-formula-text-func">${escapeHtml(word)}</span>`;
            html += '<span dir="auto" class="sheet-formula-text-lpar">(</span>';
            word = '';
        } else if (char === ')' && splits) {
            html += `${functionHTML(word)}<span dir="auto" class="sheet-formula-text-rpar">)</span>`;
            word = '';
        } else if (char === '{' && !quoted && !inString) {
            word += char;
            braces += 1;
        } else if (char === '}' && !quoted && !inString) {
            word += char;
            braces -= 1;
        } else if (char === '"' && !quoted) {
            html += inString
                ? `${escapeHtml(word)}"</span>`
                : `${functionHTML(word)}<span dir="auto" class="sheet-formula-text-string">"`;
            inString = !inString;
            word = '';
        } else if (char === "'" && !inString) {
            // A quoted sheet name, such as '1-2'!A1, stays one word: an operator inside the quotes splits nothing.
            word += char;
            quoted = !quoted;
        } else if (char === ',' && splits) {
            html += `${functionHTML(word)}<span dir="auto" class="sheet-formula-text-comma">,</span>`;
            word = '';
        } else if (formulaOperators.has(char) && splits) {
            const next = chars[i + 1] ?? '';
            let p = i - 1;
            while (p > 0 && chars[p] === ' ') p -= 1;
            const previous = chars[p] ?? '';
            if (formulaOperators.has(char + next)) {
                html += `${functionHTML(word)}${operatorHtml(char + next)}`;
                word = '';
                i += 1;
            } else if (
                char === '-' &&
                /^[0-9]$/.test(next) &&
                (['', '(', ',', ' '].includes(previous) || formulaOperators.has(previous))
            ) {
                word += char;
            } else {
                html += `${functionHTML(word)}${operatorHtml(char)}`;
                word = '';
            }
        } else {
            word += char;
        }
    }

    if (iscelldata(word.trim())) {
        const rangeIndex = formulaHints.rangeIndexes[formulaHints.functionHTMLIndex] ?? formulaHints.functionHTMLIndex;
        html += `<span class="sheet-formula-functionrange-cell" rangeindex="${rangeIndex}" dir="auto" style="color:${rangeColor(rangeIndex)};">${escapeHtml(word)}</span>`;
        setFunctionHTMLIndex(formulaHints.functionHTMLIndex + 1);
    } else if (inString) {
        html += `${escapeHtml(word)}</span>`;
    } else if (!word.includes('</span>') && word !== '') {
        const array = /{.*?}/.exec(word);
        if (array) {
            const [arrayText] = array;
            const after = array.index + arrayText.length;
            if (array.index > 0) html += plainHtml(word.slice(0, array.index));
            html += `<span dir="auto" style="color:#959a05" class="sheet-formula-text-array">${escapeHtml(arrayText)}</span>`;
            if (after < word.length) html += plainHtml(word.slice(after));
        } else {
            html += plainHtml(word);
        }
    }

    return html;
}

function operatorHtml(operator: string) {
    return `<span dir="auto" class="sheet-formula-text-calc">${escapeHtml(operator)}</span>`;
}

function plainHtml(text: string) {
    return `<span dir="auto" class="sheet-formula-text-color">${escapeHtml(text)}</span>`;
}

function getRangeIndexes(editor: HTMLDivElement) {
    const indexes: number[] = [];
    for (const span of editor.querySelectorAll('span.sheet-formula-functionrange-cell')) {
        const index = span.getAttribute('rangeindex');
        if (index) indexes.push(parseInt(index, 10));
    }
    return indexes;
}

function searchFunction(ctx: Context, searched: string) {
    const exact: FormulaFunctionEntry[] = [];
    const starting: FormulaFunctionEntry[] = [];
    const holding: FormulaFunctionEntry[] = [];
    for (const entry of FUNCTION_LIST) {
        if (entry.n === searched) exact.unshift(entry);
        else if (entry.n.startsWith(searched)) starting.unshift(entry);
        else if (entry.n.includes(searched)) holding.unshift(entry);
        if (exact.length + starting.length + holding.length >= 10) break;
    }
    const found = [...exact, ...starting, ...holding];
    if (found.length > 0) ctx.functionCandidates = found;
}

export function insertFormulaFunctionDom(target: HTMLElement, formulaName: string): boolean {
    const deleteCount = tokenAtCaret()?.textContent?.length ?? 0;
    target.focus();

    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return false;

    const range = selection.getRangeAt(0);
    if (deleteCount !== 0) {
        const startOffset = Math.max(range.startOffset - deleteCount, 0);
        const endOffset = range.startOffset;
        range.setStart(range.startContainer, startOffset);
        range.setEnd(range.startContainer, endOffset);
        range.deleteContents();
    }

    const span = (className: string, text: string) => {
        const element = document.createElement('span');
        element.dir = 'auto';
        element.className = className;
        element.textContent = text;
        return element;
    };
    const functionNode = span('sheet-formula-text-func', formulaName);
    const lParNode = span('sheet-formula-text-lpar', '(');

    if (range.startContainer.parentNode) {
        range.setStart(range.startContainer.parentNode, 1);
    }
    range.insertNode(lParNode);
    range.insertNode(functionNode);
    range.collapse();
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
}

function tokenAtCaret() {
    const selection = window.getSelection();
    if (!selection?.anchorNode) return null;
    const { anchorNode, anchorOffset } = selection;

    if (anchorNode.parentNode?.nodeName.toLowerCase() === 'span' && anchorOffset !== 0) {
        if ((anchorNode.textContent ?? '').trim().length === 0 && anchorNode.parentNode.previousSibling) {
            return anchorNode.parentNode.previousSibling;
        }
        return anchorNode.parentNode;
    }
    if (anchorNode instanceof HTMLElement && isEditor(anchorNode)) {
        const spans = anchorNode.querySelectorAll('span');
        const lastSpan = spans[spans.length - 1];
        if ((lastSpan?.innerText ?? '').trim().length === 0 && spans.length > 1) {
            return spans[0];
        }
        return lastSpan;
    }
    if (isEditor(anchorNode.parentElement) || anchorOffset === 0) {
        const token = anchorOffset === 0 ? anchorNode.parentNode : anchorNode;
        return token?.previousSibling ?? null;
    }

    return null;
}

// The cell editor or the formula bar.
function isEditor(element: Element | null) {
    return element?.id === 'sheet-rich-text-editor' || element?.id === 'sheet-functionbox-cell';
}

function enclosingFunctionName(editor: HTMLDivElement, token: Node) {
    const spans = editor.querySelectorAll('span');
    const siblings: readonly Node[] = [...(token.parentNode?.childNodes ?? [])];
    const currentIndex = siblings.indexOf(token);
    if (currentIndex < 0 || !spans[currentIndex]) return null;

    if (spans[currentIndex].classList.contains('sheet-formula-text-func')) {
        return spans[currentIndex].textContent;
    }

    let closedCall: [number, number] = [-1, -1];
    for (let i = currentIndex - 1; i > 0; i -= 1) {
        const span = spans[i];
        if (
            !span.classList.contains('sheet-formula-text-func') &&
            !FUNCTIONS_BY_NAME.has((span.textContent ?? '').trim().toUpperCase())
        ) {
            continue;
        }

        // A call closed before the caret is not the one it sits in. Its span is kept, so the closing bracket of a
        // call nested in it does not close the next candidate too.
        let closedAt = -1;
        for (let a = i; a <= currentIndex; a += 1) {
            if (a >= closedCall[0] && a <= closedCall[1]) continue;
            if (spans[a].classList.contains('sheet-formula-text-rpar')) {
                closedAt = a;
                break;
            }
        }
        if (closedAt === -1) return span.textContent;
        closedCall = [i, closedAt];
    }

    return null;
}

export function updateFunctionHint(ctx: Context, editor: HTMLDivElement) {
    const token = tokenAtCaret();
    if (!token) return;

    const text = (token.textContent ?? '').trim();
    if (/^[a-zA-Z_]+$/.test(text)) {
        searchFunction(ctx, text.toUpperCase());
        ctx.functionHint = null;
    } else {
        ctx.functionHint = enclosingFunctionName(editor, token)?.toUpperCase();
        ctx.functionCandidates = [];
    }
}

// Takes away what a formula being typed shows, the function list and hint and the boxes over its ranges, and its pick.
export function clearFormulaAids(ctx: Context) {
    endPick(ctx);
    ctx.formulaRangeHighlight = [];
    ctx.functionHint = null;
    ctx.functionCandidates = [];
}

// Ends the pick of a range into a formula. The next press starts another where the caret takes one, or ends the edit.
export function endPick(ctx: Context) {
    ctx.formulaRangeSelect = undefined;
    ctx.picker.picked = undefined;
    ctx.picker.picking = undefined;
}

// Whether the caret sits where a picked range goes: in a formula, after an opening bracket, a comma or an operator. It
// also notes the span the range goes after.
export function caretTakesRange(ctx: Context) {
    const selection = window.getSelection();
    if (!selection?.isCollapsed) return false;
    let anchor = selection.anchorNode;
    if (!anchor?.textContent) return false;
    const element = anchor instanceof Element ? anchor : anchor.parentElement;
    const editor = element?.closest('#sheet-rich-text-editor, #sheet-functionbox-cell');
    if (!editor?.textContent?.startsWith('=')) return false;
    const { anchorOffset } = selection;
    if (anchor.parentNode?.nodeName.toLowerCase() === 'span' && anchorOffset !== 0) {
        ctx.picker.valueTo = anchor.parentNode;
        const text = anchor.textContent.trim();
        const previous = anchor.parentNode.previousSibling;
        if (text === '' && previous) return opensRange((previous.textContent ?? '').trim().slice(-1));
        return opensRange(text.charAt(anchorOffset - 1));
    }
    if (anchor instanceof HTMLElement && isEditor(anchor)) {
        const spans = anchor.querySelectorAll('span');
        const lastSpan = spans[spans.length - 1];
        let text = (lastSpan?.innerText ?? '').trim();
        ctx.picker.valueTo = lastSpan;
        if (text === '' && spans.length > 1) {
            const previous = spans[spans.length - 2];
            text = previous.innerText.trim();
            ctx.picker.valueTo = previous;
        }
        return opensRange(text.slice(-1));
    }
    if (isEditor(anchor.parentElement) || anchorOffset === 0) {
        if (anchorOffset === 0) {
            anchor = anchor.parentNode;
        }
        const previous = anchor?.previousSibling;
        if (previous?.textContent == null) return false;
        ctx.picker.valueTo = previous;
        return opensRange(previous.textContent.trim().slice(-1));
    }

    return false;
}

function opensRange(text: string) {
    return text === '(' || text === ',' || text === '=' || text === '&' || formulaOperators.has(text);
}

// What a formula opens with in the editor: `=NAME(`, each part in the color of plain formula text.
export function functionCallHtml(name: string) {
    return `<span dir="auto" class="sheet-formula-text-color">=</span><span dir="auto" class="sheet-formula-text-color">${escapeHtml(name)}</span><span dir="auto" class="sheet-formula-text-color">(</span>`;
}

// Takes an input in one editor over into the other, which until then holds the text from before it. An input that is
// not `finished` is half of a change the browser still makes, which a rebuild of its editor would break.
export function handleFormulaInput(
    ctx: Context,
    copyTo: HTMLDivElement | null,
    editor: HTMLDivElement,
    { finished = true, refreshRangeSelect = true }: { finished?: boolean; refreshRangeSelect?: boolean } = {},
) {
    const text = editor.innerText;
    const caret = selectionTextOffsets(editor)?.end ?? text.length;
    if (text.startsWith('=') && !finished) {
        if (copyTo) copyTo.innerHTML = functionHTMLGenerate(text);
    } else if (text.startsWith('=')) {
        if (!refreshRangeSelect) setRangeIndexes(getRangeIndexes(editor));
        const html = functionHTMLGenerate(text);
        if (!refreshRangeSelect && formulaHints.functionHTMLIndex < formulaHints.rangeIndexes.length)
            refreshRangeSelect = true;

        resetRangeIndexes();

        editor.innerHTML = html;
        if (copyTo) copyTo.innerHTML = html;
        selectTextOffsets(editor, caret, caret);

        if (refreshRangeSelect) {
            endPick(ctx);
            createRangeHighlight(ctx, html);
            updateFunctionHint(ctx, editor);
        }
    } else if (copyTo?.innerText.startsWith('=') || editor.querySelector('[class^="sheet-formula"]')) {
        // The text is no formula any more, though its colored spans can outlast a composition.
        clearFormulaAids(ctx);
        const html = escapeHtml(text);
        if (copyTo) copyTo.innerHTML = html;
        if (!finished) return;
        editor.innerHTML = html;
        selectTextOffsets(editor, caret, caret);
    } else if (copyTo?.id === 'sheet-rich-text-editor') {
        replaceEditorText(copyTo, editedCellLook(ctx), text, caret);
    } else if (copyTo) {
        copyTo.innerHTML = escapeHtml(text);
    }
}
