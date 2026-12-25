// The Insert link and Edit link dialog, which the link card opens in the sheet's dialog slot. It edits a cell's link
// to a web page, a range or a sheet in the workbook, and its Apply refuses an address Sheets can't open, with the
// reason under the field. The cell is ctx.linkTarget, which moves as rows and columns do. Picking a range hands the
// dialog's place to the range picker, which opens it again with the draft, back on the link's cell.

import type { CellLinkType } from '@workspace/lib/sheets';
import { Field, FieldLabel } from '@workspace/ui/components/field';
import { FormDialog, FormDialogForm } from '@workspace/ui/components/form-dialog';
import { LinkAddressField, LinkTextField } from '@workspace/ui/components/link-fields';
import { OptionSelect } from '@workspace/ui/components/option-select';
import { TextField } from '@workspace/ui/components/text-field';
import { useContext, useState } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import { useDialog, useDialogProps } from '../../hooks/useDialog';
import type { LinkOrigin, ViewportPoint } from '../../state';
import {
    badRangeError,
    cardLink,
    cellRectAt,
    computeOverlayRegions,
    freezeOf,
    NO_RANGE_MESSAGE,
    normalizeSelection,
    overlayAnchorToViewport,
    overlayRegionForCell,
} from '../../state';
import { selectSheet } from '../../state/writers/layout';
import { saveLink } from '../../state/writers/links';
import { CellRangeDialog, PickRangeButton } from '../CellRangeDialog';

// The range picker opens a few pixels under the link's cell.
const RANGE_PICKER_GAP = 5;

const LINK_TYPES: { label: string; value: CellLinkType }[] = [
    { label: 'Webpages', value: 'webpage' },
    { label: 'Cell range', value: 'range' },
    { label: 'Sheet', value: 'sheet' },
];

// The fields as the user left them when the range picker took this dialog's place.
type LinkDraft = { text: string; type: CellLinkType; address: string };

export function LinkEditDialog({ link, draft }: { link: LinkOrigin; draft?: LinkDraft }) {
    const { getContext, setContext, refs } = useContext(WorkbookContext);
    const book = useWorkbook((c) => c.book);
    const sheetId = useWorkbook((c) => c.linkTarget?.sheetId ?? c.currentSheetId);
    const dialogProps = useDialogProps();
    const { showDialog, showNonModalDialog } = useDialog();
    const [displayText, setDisplayText] = useState(draft?.text ?? link.originText);
    const [linkType, setLinkType] = useState(draft?.type ?? link.originType);
    const [linkAddress, setLinkAddress] = useState(draft?.address ?? link.originAddress);
    const typed = cardLink(book, link, linkType, linkAddress, sheetId);

    // The position is in sheet-content coordinates, where the cell's overlay region applies the pane's scroll. The
    // picker is portaled and fixed, so it is converted here off the same pane the region would use.
    const rangePickerAnchor = (): ViewportPoint | undefined => {
        const area = refs.cellArea.current;
        const ctx = getContext();
        if (!area || !ctx.linkTarget) return undefined;
        const { left: areaLeft, top: areaTop } = area.getBoundingClientRect();
        const { row, column } = ctx.linkTarget.range;
        const { left, bottom } = cellRectAt(ctx, row[0], column[0]);
        const freeze = freezeOf(ctx);
        const regions = computeOverlayRegions(freeze, ctx.cellmainWidth, ctx.cellmainHeight);
        const { fixedLeft, fixedTop } = overlayRegionForCell(regions, freeze, row[0], column[0]);
        return overlayAnchorToViewport(
            left,
            bottom + RANGE_PICKER_GAP,
            areaLeft,
            areaTop,
            fixedLeft,
            fixedTop,
            refs.globalCache.scrollLeft,
            refs.globalCache.scrollTop,
        );
    };

    // A pick may wander to another sheet, so coming back also goes back to the link's sheet and cell. The picker's
    // Select comes back with the picked range, and Cancel or Escape with the draft as it was.
    const pickRange = (before: LinkDraft) => {
        const reopen = (address: string) => {
            setContext((ctx, apply) => {
                const { linkTarget } = ctx;
                if (!linkTarget || !selectSheet(ctx, apply, linkTarget.sheetId)) return;
                ctx.selections = normalizeSelection(ctx, [linkTarget.range]);
            });
            showDialog(<LinkEditDialog link={link} draft={{ ...before, address }} />);
        };
        const cancel = () => reopen(before.address);
        showNonModalDialog(<CellRangeDialog value={before.address} onConfirm={reopen} onCancel={cancel} />, {
            anchor: rangePickerAnchor(),
            onEscape: cancel,
        });
    };

    return (
        <FormDialog {...dialogProps} title={link.originAddress ? 'Edit link' : 'Insert link'}>
            <FormDialogForm
                submitLabel="Apply"
                changed={
                    displayText !== link.originText ||
                    linkType !== link.originType ||
                    linkAddress !== link.originAddress
                }
                onSubmit={() => {
                    let saved = false;
                    setContext((ctx, apply) => {
                        saved = saveLink(ctx, apply, link, displayText, linkType, linkAddress);
                    });
                    return saved ? undefined : false;
                }}
            >
                <LinkTextField value={displayText} onValueChange={setDisplayText} />
                <Field>
                    <FieldLabel htmlFor="link-type">Link type</FieldLabel>
                    <OptionSelect
                        id="link-type"
                        value={linkType}
                        onChange={(value) => {
                            if (value === 'range') {
                                pickRange({ text: displayText, type: value, address: '' });
                                return;
                            }
                            if (value === 'sheet') {
                                const { name } = getContext().book.sheets()[0].fields;
                                if (!displayText) setDisplayText(name);
                                setLinkAddress(name);
                            } else {
                                setLinkAddress('');
                            }
                            setLinkType(value);
                        }}
                        options={LINK_TYPES}
                        className="w-full"
                    />
                </Field>
                {linkType === 'webpage' && <LinkAddressField value={linkAddress} onValueChange={setLinkAddress} />}
                {linkType === 'range' && (
                    <TextField
                        label="Cell range"
                        spellCheck={false}
                        value={linkAddress}
                        onChange={setLinkAddress}
                        endAddon={
                            <PickRangeButton
                                label="Select cell range"
                                onPick={() => pickRange({ text: displayText, type: linkType, address: linkAddress })}
                            />
                        }
                        problem={!linkAddress && NO_RANGE_MESSAGE}
                        error={badRangeError(linkAddress, typed !== undefined)}
                    />
                )}
                {linkType === 'sheet' && (
                    <Field>
                        <FieldLabel htmlFor="link-sheet">Worksheet</FieldLabel>
                        <OptionSelect
                            id="link-sheet"
                            value={linkAddress}
                            onChange={(value) => {
                                if (!displayText) setDisplayText(value);
                                setLinkAddress(value);
                            }}
                            options={book.sheets().map(({ fields: { name } }) => ({ value: name, label: name }))}
                            className="w-full"
                        />
                    </Field>
                )}
            </FormDialogForm>
        </FormDialog>
    );
}
