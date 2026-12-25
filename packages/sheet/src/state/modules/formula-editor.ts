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
export function functionHTMLGenerate(txt: string) {
    if (!txt.startsWith('=')) {
        return escapeHtml(txt);
    }

    resetFunctionHTMLIndex();

    return `<span dir="auto" class="sheet-formula-text-color">=</span>${functionHTML(txt)}`;
}

function functionHTML(txt: string) {
    if (txt[0] === '=') {
        txt = txt.slice(1);
    }

    const chars = txt.split('');
    let i = 0;
    let word = '';
    let html = '';
    const matchConfig = {
        squote: 0,
        dquote: 0,
        braces: 0,
    };

    while (i < chars.length) {
        const char = chars[i];

        if (char === '(' && matchConfig.squote === 0 && matchConfig.dquote === 0 && matchConfig.braces === 0) {
            if (word.length > 0) {
                html += `<span dir="auto" class="sheet-formula-text-func">${escapeHtml(word)}</span><span dir="auto" class="sheet-formula-text-lpar">(</span>`;
            } else {
                html += '<span dir="auto" class="sheet-formula-text-lpar">(</span>';
            }

            word = '';
        } else if (char === ')' && matchConfig.squote === 0 && matchConfig.dquote === 0 && matchConfig.braces === 0) {
            html += `${functionHTML(word)}<span dir="auto" class="sheet-formula-text-rpar">)</span>`;
            word = '';
        } else if (char === '{' && matchConfig.squote === 0 && matchConfig.dquote === 0) {
            word += '{';
            matchConfig.braces += 1;
        } else if (char === '}' && matchConfig.squote === 0 && matchConfig.dquote === 0) {
            word += '}';
            matchConfig.braces -= 1;
        } else if (char === '"' && matchConfig.squote === 0) {
            if (matchConfig.dquote > 0) {
                if (word.length > 0) {
                    html += `${escapeHtml(word)}"</span>`;
                } else {
                    html += '"</span>';
                }

                matchConfig.dquote -= 1;
                word = '';
            } else {
                matchConfig.dquote += 1;

                if (word.length > 0) {
                    html += `${functionHTML(word)}<span dir="auto" class="sheet-formula-text-string">"`;
                } else {
                    html += '<span dir="auto" class="sheet-formula-text-string">"';
                }

                word = '';
            }
        }
        // A quoted sheet name, such as '1-2'!A1, stays one word: an operator inside the quotes splits nothing.
        else if (char === "'" && matchConfig.dquote === 0) {
            word += "'";
            matchConfig.squote = matchConfig.squote === 0 ? 1 : 0;
        } else if (char === ',' && matchConfig.squote === 0 && matchConfig.dquote === 0 && matchConfig.braces === 0) {
            html += `${functionHTML(word)}<span dir="auto" class="sheet-formula-text-comma">,</span>`;
            word = '';
        } else if (char === '&' && matchConfig.squote === 0 && matchConfig.dquote === 0 && matchConfig.braces === 0) {
            if (word.length > 0) {
                html += `${functionHTML(word)}<span dir="auto" class="sheet-formula-text-calc">&amp;</span>`;
                word = '';
            } else {
                html += '<span dir="auto" class="sheet-formula-text-calc">&amp;</span>';
            }
        } else if (
            formulaOperators.has(char) &&
            matchConfig.squote === 0 &&
            matchConfig.dquote === 0 &&
            matchConfig.braces === 0
        ) {
            let next = '';
            if (i + 1 < chars.length) {
                next = chars[i + 1];
            }

            let p = i - 1;
            let previous = null;
            if (p >= 0) {
                do {
                    previous = chars[p];
                    p -= 1;
                } while (p >= 0 && previous === ' ');
            }

            if (formulaOperators.has(char + next)) {
                if (word.length > 0) {
                    html += `${functionHTML(
                        word,
                    )}<span dir="auto" class="sheet-formula-text-calc">${escapeHtml(char + next)}</span>`;
                    word = '';
                } else {
                    html += `<span dir="auto" class="sheet-formula-text-calc">${escapeHtml(char + next)}</span>`;
                }

                i += 1;
            } else if (
                !/[^0-9]/.test(next) &&
                char === '-' &&
                (previous === '(' ||
                    previous === null ||
                    previous === ',' ||
                    previous === ' ' ||
                    formulaOperators.has(previous))
            ) {
                word += char;
            } else {
                if (word.length > 0) {
                    html += `${functionHTML(
                        word,
                    )}<span dir="auto" class="sheet-formula-text-calc">${escapeHtml(char)}</span>`;
                    word = '';
                } else {
                    html += `<span dir="auto" class="sheet-formula-text-calc">${escapeHtml(char)}</span>`;
                }
            }
        } else {
            word += char;
        }

        if (i === chars.length - 1) {
            if (iscelldata(word.trim())) {
                const rangeIndex =
                    formulaHints.rangeIndexes.length > formulaHints.functionHTMLIndex
                        ? formulaHints.rangeIndexes[formulaHints.functionHTMLIndex]
                        : formulaHints.functionHTMLIndex;
                html += `<span class="sheet-formula-functionrange-cell" rangeindex="${rangeIndex}" dir="auto" style="color:${rangeColor(rangeIndex)};">${escapeHtml(word)}</span>`;
                setFunctionHTMLIndex(formulaHints.functionHTMLIndex + 1);
            } else if (matchConfig.dquote > 0) {
                html += `${escapeHtml(word)}</span>`;
            } else if (!word.includes('</span>') && word.length > 0) {
                const arrayMatch = /{.*?}/.exec(word);

                if (arrayMatch) {
                    const [arraytxt] = arrayMatch;
                    const arraystart = arrayMatch.index;
                    let alltxt = '';

                    if (arraystart > 0) {
                        alltxt += `<span dir="auto" class="sheet-formula-text-color">${escapeHtml(word.slice(0, arraystart))}</span>`;
                    }

                    alltxt += `<span dir="auto" style="color:#959a05" class="sheet-formula-text-array">${escapeHtml(arraytxt)}</span>`;

                    if (arraystart + arraytxt.length < word.length) {
                        alltxt += `<span dir="auto" class="sheet-formula-text-color">${escapeHtml(word.slice(arraystart + arraytxt.length))}</span>`;
                    }

                    html += alltxt;
                } else {
                    html += `<span dir="auto" class="sheet-formula-text-color">${escapeHtml(word)}</span>`;
                }
            }
        }

        i += 1;
    }

    return html;
}

function getRangeIndexes($editor: HTMLDivElement) {
    const res: number[] = [];
    for (const ele of $editor.querySelectorAll('span.sheet-formula-functionrange-cell')) {
        const indexStr = ele.getAttribute('rangeindex');
        if (indexStr) res.push(parseInt(indexStr, 10));
    }
    return res;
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
    const searchTxt = tokenAtCaret()?.textContent || '';
    const deleteCount = searchTxt.length;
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
    const currSelection = window.getSelection();
    if (!currSelection) return null;
    const { anchorNode, anchorOffset } = currSelection;

    if (!anchorNode) return null;

    if (anchorNode.parentNode?.nodeName?.toLowerCase() === 'span' && anchorOffset !== 0) {
        if ((anchorNode.textContent ?? '').trim().length === 0 && anchorNode.parentNode.previousSibling) {
            return anchorNode.parentNode.previousSibling;
        }
        return anchorNode.parentNode;
    }
    if (
        anchorNode instanceof HTMLElement &&
        (anchorNode.id === 'sheet-rich-text-editor' || anchorNode.id === 'sheet-functionbox-cell')
    ) {
        const spans = anchorNode.querySelectorAll('span');
        const lastSpan = spans[spans.length - 1];
        if ((lastSpan?.innerText ?? '').trim().length === 0 && spans.length > 1) {
            return spans[0];
        }
        return lastSpan;
    }
    if (
        anchorNode?.parentElement?.id === 'sheet-rich-text-editor' ||
        anchorNode?.parentElement?.id === 'sheet-functionbox-cell' ||
        anchorOffset === 0
    ) {
        const newAnchorNode = anchorOffset === 0 ? anchorNode?.parentNode : anchorNode;

        if (newAnchorNode?.previousSibling) {
            return newAnchorNode?.previousSibling;
        }
    }

    return null;
}

function enclosingFunctionName($editor: HTMLDivElement, currSelection: Node) {
    const $span = $editor.querySelectorAll('span');
    const siblings: readonly Node[] = [...(currSelection.parentNode?.childNodes ?? [])];
    const currentIndex = siblings.indexOf(currSelection);
    if (currentIndex < 0 || !$span[currentIndex]) return null;

    if ($span[currentIndex].classList.contains('sheet-formula-text-func')) {
        return $span[currentIndex].textContent;
    }

    let exceptIndex: [number, number] = [-1, -1];
    for (let i = currentIndex - 1; i > 0; i -= 1) {
        const $cur = $span[i];
        if (
            !$cur.classList.contains('sheet-formula-text-func') &&
            !FUNCTIONS_BY_NAME.has(($cur.textContent ?? '').trim().toUpperCase())
        ) {
            continue;
        }

        // A call closed before the caret is not the one it sits in. Its span is kept, so the closing bracket of a
        // call nested in it does not close the next candidate too.
        let closedAt = -1;
        for (let a = i; a <= currentIndex; a += 1) {
            if (a >= exceptIndex[0] && a <= exceptIndex[1]) continue;
            if ($span[a].classList.contains('sheet-formula-text-rpar')) {
                closedAt = a;
                break;
            }
        }
        if (closedAt === -1) return $cur.textContent;
        exceptIndex = [i, closedAt];
    }

    return null;
}

export function updateFunctionHint(ctx: Context, $editor: HTMLDivElement) {
    const currSelection = tokenAtCaret();
    if (!currSelection) return;

    const currText = (currSelection.textContent ?? '').trim();
    if (/^[a-zA-Z_]+$/.test(currText)) {
        searchFunction(ctx, currText.toUpperCase());
        ctx.functionHint = null;
    } else {
        const funcName = enclosingFunctionName($editor, currSelection);
        ctx.functionHint = funcName?.toUpperCase();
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
    const currSelection = window.getSelection();
    if (!currSelection?.isCollapsed) return false;
    let anchor = currSelection.anchorNode;
    if (!anchor?.textContent) return false;
    const element = anchor instanceof Element ? anchor : anchor.parentElement;
    const editor = element?.closest('#sheet-rich-text-editor, #sheet-functionbox-cell');
    if (!editor?.textContent?.startsWith('=')) return false;
    const { anchorOffset } = currSelection;
    if (anchor.parentNode?.nodeName.toLowerCase() === 'span' && anchorOffset !== 0) {
        let txt = anchor.textContent.trim();
        let lasttxt = '';

        if (txt.length === 0 && anchor.parentNode.previousSibling) {
            const ahr = anchor.parentNode.previousSibling;
            txt = (ahr.textContent ?? '').trim();
            lasttxt = txt.slice(-1);
            ctx.picker.valueTo = anchor.parentNode;
        } else {
            lasttxt = txt.charAt(anchorOffset - 1);
            ctx.picker.valueTo = anchor.parentNode;
        }

        return opensRange(lasttxt);
    } else if (
        anchor instanceof HTMLElement &&
        (anchor.id === 'sheet-rich-text-editor' || anchor.id === 'sheet-functionbox-cell')
    ) {
        const spans = anchor.querySelectorAll('span');
        const lastSpan = spans[spans.length - 1];
        let txt = (lastSpan?.innerText ?? '').trim();

        ctx.picker.valueTo = lastSpan;

        if (txt.length === 0 && spans.length > 1) {
            const prev = spans[spans.length - 2];
            txt = prev.innerText.trim();
            ctx.picker.valueTo = prev;
        }

        return opensRange(txt.slice(-1));
    } else if (
        anchor.parentElement?.id === 'sheet-rich-text-editor' ||
        anchor.parentElement?.id === 'sheet-functionbox-cell' ||
        anchorOffset === 0
    ) {
        if (anchorOffset === 0) {
            anchor = anchor.parentNode;
        }
        const previous = anchor?.previousSibling;
        if (previous?.textContent == null) return false;
        const txt = previous.textContent.trim();
        ctx.picker.valueTo = previous;
        return opensRange(txt.slice(-1));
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
    $copyTo: HTMLDivElement | null,
    $editor: HTMLDivElement,
    { finished = true, refreshRangeSelect = true }: { finished?: boolean; refreshRangeSelect?: boolean } = {},
) {
    const text = $editor.innerText;
    const caret = selectionTextOffsets($editor)?.end ?? text.length;
    if (text.startsWith('=') && !finished) {
        if ($copyTo) $copyTo.innerHTML = functionHTMLGenerate(text);
    } else if (text.startsWith('=')) {
        if (!refreshRangeSelect) setRangeIndexes(getRangeIndexes($editor));
        const html = functionHTMLGenerate(text);
        if (!refreshRangeSelect && formulaHints.functionHTMLIndex < formulaHints.rangeIndexes.length)
            refreshRangeSelect = true;

        resetRangeIndexes();

        $editor.innerHTML = html;
        if ($copyTo) $copyTo.innerHTML = html;
        selectTextOffsets($editor, caret, caret);

        if (refreshRangeSelect) {
            endPick(ctx);
            createRangeHighlight(ctx, html);
            updateFunctionHint(ctx, $editor);
        }
    } else if ($copyTo?.innerText.startsWith('=') || $editor.querySelector('[class^="sheet-formula"]')) {
        // The text is no formula any more, though its colored spans can outlast a composition.
        clearFormulaAids(ctx);
        const html = escapeHtml(text);
        if ($copyTo) $copyTo.innerHTML = html;
        if (!finished) return;
        $editor.innerHTML = html;
        selectTextOffsets($editor, caret, caret);
    } else if ($copyTo?.id === 'sheet-rich-text-editor') {
        replaceEditorText($copyTo, editedCellLook(ctx), text, caret);
    } else if ($copyTo) {
        $copyTo.innerHTML = escapeHtml(text);
    }
}
