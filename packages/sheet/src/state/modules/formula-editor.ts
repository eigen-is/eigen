// Editing a formula as text: functionHTMLGenerate colors its references, numbers and strings as spans, and
// handleFormulaInput takes each input in the cell editor or the formula bar over into the other one, rebuilds the
// spans with the caret put back, and updates the reference highlights on the grid. The helpers here also read the token
// at the caret, for the function suggestions and the hint of the function the caret is in.

import { escapeHtml } from '@workspace/lib/html';
import { formulaOperators, iscelldata } from '../../engine/formula-utils';
import type { Context } from '../context';
import { clearFormulaAids, editedCellLook, endRangeSelect } from './cell';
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

    const funcstack = txt.split('');
    let i = 0;
    let str = '';
    let function_str = '';
    const matchConfig = {
        bracket: 0,
        comma: 0,
        squote: 0,
        dquote: 0,
        braces: 0,
    };

    while (i < funcstack.length) {
        const s = funcstack[i];

        if (s === '(' && matchConfig.squote === 0 && matchConfig.dquote === 0 && matchConfig.braces === 0) {
            matchConfig.bracket += 1;

            if (str.length > 0) {
                function_str += `<span dir="auto" class="sheet-formula-text-func">${escapeHtml(str)}</span><span dir="auto" class="sheet-formula-text-lpar">(</span>`;
            } else {
                function_str += '<span dir="auto" class="sheet-formula-text-lpar">(</span>';
            }

            str = '';
        } else if (s === ')' && matchConfig.squote === 0 && matchConfig.dquote === 0 && matchConfig.braces === 0) {
            matchConfig.bracket -= 1;
            function_str += `${functionHTML(str)}<span dir="auto" class="sheet-formula-text-rpar">)</span>`;
            str = '';
        } else if (s === '{' && matchConfig.squote === 0 && matchConfig.dquote === 0) {
            str += '{';
            matchConfig.braces += 1;
        } else if (s === '}' && matchConfig.squote === 0 && matchConfig.dquote === 0) {
            str += '}';
            matchConfig.braces -= 1;
        } else if (s === '"' && matchConfig.squote === 0) {
            if (matchConfig.dquote > 0) {
                if (str.length > 0) {
                    function_str += `${escapeHtml(str)}"</span>`;
                } else {
                    function_str += '"</span>';
                }

                matchConfig.dquote -= 1;
                str = '';
            } else {
                matchConfig.dquote += 1;

                if (str.length > 0) {
                    function_str += `${functionHTML(str)}<span dir="auto" class="sheet-formula-text-string">"`;
                } else {
                    function_str += '<span dir="auto" class="sheet-formula-text-string">"';
                }

                str = '';
            }
        }
        // A quoted sheet name, such as '1-2'!A1, stays one word: an operator inside the quotes splits nothing.
        else if (s === "'" && matchConfig.dquote === 0) {
            str += "'";
            matchConfig.squote = matchConfig.squote === 0 ? 1 : 0;
        } else if (s === ',' && matchConfig.squote === 0 && matchConfig.dquote === 0 && matchConfig.braces === 0) {
            function_str += `${functionHTML(str)}<span dir="auto" class="sheet-formula-text-comma">,</span>`;
            str = '';
        } else if (s === '&' && matchConfig.squote === 0 && matchConfig.dquote === 0 && matchConfig.braces === 0) {
            if (str.length > 0) {
                function_str += `${functionHTML(str)}<span dir="auto" class="sheet-formula-text-calc">&amp;</span>`;
                str = '';
            } else {
                function_str += '<span dir="auto" class="sheet-formula-text-calc">&amp;</span>';
            }
        } else if (
            formulaOperators.has(s) &&
            matchConfig.squote === 0 &&
            matchConfig.dquote === 0 &&
            matchConfig.braces === 0
        ) {
            let s_next = '';
            if (i + 1 < funcstack.length) {
                s_next = funcstack[i + 1];
            }

            let p = i - 1;
            let s_pre = null;
            if (p >= 0) {
                do {
                    s_pre = funcstack[p];
                    p -= 1;
                } while (p >= 0 && s_pre === ' ');
            }

            if (formulaOperators.has(s + s_next)) {
                if (str.length > 0) {
                    function_str += `${functionHTML(
                        str,
                    )}<span dir="auto" class="sheet-formula-text-calc">${escapeHtml(s + s_next)}</span>`;
                    str = '';
                } else {
                    function_str += `<span dir="auto" class="sheet-formula-text-calc">${escapeHtml(s + s_next)}</span>`;
                }

                i += 1;
            } else if (
                !/[^0-9]/.test(s_next) &&
                s === '-' &&
                (s_pre === '(' || s_pre === null || s_pre === ',' || s_pre === ' ' || formulaOperators.has(s_pre))
            ) {
                str += s;
            } else {
                if (str.length > 0) {
                    function_str += `${functionHTML(
                        str,
                    )}<span dir="auto" class="sheet-formula-text-calc">${escapeHtml(s)}</span>`;
                    str = '';
                } else {
                    function_str += `<span dir="auto" class="sheet-formula-text-calc">${escapeHtml(s)}</span>`;
                }
            }
        } else {
            str += s;
        }

        if (i === funcstack.length - 1) {
            if (iscelldata(str.trim())) {
                const rangeIndex =
                    formulaHints.rangeIndexes.length > formulaHints.functionHTMLIndex
                        ? formulaHints.rangeIndexes[formulaHints.functionHTMLIndex]
                        : formulaHints.functionHTMLIndex;
                function_str += `<span class="sheet-formula-functionrange-cell" rangeindex="${rangeIndex}" dir="auto" style="color:${rangeColor(rangeIndex)};">${escapeHtml(str)}</span>`;
                setFunctionHTMLIndex(formulaHints.functionHTMLIndex + 1);
            } else if (matchConfig.dquote > 0) {
                function_str += `${escapeHtml(str)}</span>`;
            } else if (!str.includes('</span>') && str.length > 0) {
                const arrayMatch = /{.*?}/.exec(str);

                if (arrayMatch) {
                    const [arraytxt] = arrayMatch;
                    const arraystart = arrayMatch.index;
                    let alltxt = '';

                    if (arraystart > 0) {
                        alltxt += `<span dir="auto" class="sheet-formula-text-color">${escapeHtml(str.slice(0, arraystart))}</span>`;
                    }

                    alltxt += `<span dir="auto" style="color:#959a05" class="sheet-formula-text-array">${escapeHtml(arraytxt)}</span>`;

                    if (arraystart + arraytxt.length < str.length) {
                        alltxt += `<span dir="auto" class="sheet-formula-text-color">${escapeHtml(str.slice(arraystart + arraytxt.length))}</span>`;
                    }

                    function_str += alltxt;
                } else {
                    function_str += `<span dir="auto" class="sheet-formula-text-color">${escapeHtml(str)}</span>`;
                }
            }
        }

        i += 1;
    }

    return function_str;
}

function getRangeIndexes($editor: HTMLDivElement) {
    const res: number[] = [];
    for (const ele of $editor.querySelectorAll('span.sheet-formula-functionrange-cell')) {
        const indexStr = ele.getAttribute('rangeindex');
        if (indexStr) res.push(parseInt(indexStr, 10));
    }
    return res;
}

function searchFunction(ctx: Context, searchtxt: string) {
    const f: FormulaFunctionEntry[] = [];
    const s: FormulaFunctionEntry[] = [];
    const t: FormulaFunctionEntry[] = [];
    let result_i = 0;

    for (let i = 0; i < FUNCTION_LIST.length; i += 1) {
        const item = FUNCTION_LIST[i];
        const { n } = item;

        if (n === searchtxt) {
            f.unshift(item);
            result_i += 1;
        } else if (n.startsWith(searchtxt)) {
            s.unshift(item);
            result_i += 1;
        } else if (n.includes(searchtxt)) {
            t.unshift(item);
            result_i += 1;
        }

        if (result_i >= 10) {
            break;
        }
    }

    const list = [...f, ...s, ...t];
    if (list.length <= 0) {
        return;
    }

    ctx.functionCandidates = list;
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

// Whether the caret sits where a picked range goes, after an opening bracket, a comma or an operator. It also notes
// the span the range goes after.
export function caretTakesRange(ctx: Context) {
    const currSelection = window.getSelection();
    if (currSelection == null) return false;
    let anchor = currSelection.anchorNode;
    if (!anchor?.textContent) return false;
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
    // A character typed with Option lands in a closed cell without opening it, and is then no edit.
    if (ctx.editingCellPosition.length === 0) return;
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
            endRangeSelect(ctx);
            createRangeHighlight(ctx, html);

            ctx.picker.started = false;
            ctx.picker.dragColumn = false;
            ctx.picker.dragRow = false;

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
