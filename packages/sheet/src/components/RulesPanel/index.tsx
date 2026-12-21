// The panel beside the grid for a sheet's conditional formats or its data-validation rules: their list, or the editor
// of one in its place. The host mounts it in the Workbook's right slot and says which kind it shows. Opened with no
// rule on the selected cells it starts on a new one, and an editor whose rule or sheet somebody deleted gives way to
// the list. While hidden, as under a panel that covers it, it stays mounted and draws nothing, so a draft lives on. As
// it closes the grid takes the focus. On a phone it covers the workbook.

import { DetailColumn, useLayout } from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { cn } from '@workspace/ui/lib/utils';
import { Plus } from 'lucide-react';
import { useContext, useEffect, useState } from 'react';
import { useWorkbook, WorkbookContext } from '../../context';
import { useCellEditorRefocus } from '../../hooks/useCellEditorRefocus';
import type { Context, RulesKind } from '../../state';
import { selectedRanges } from '../../state';
import { ConditionEditor } from './condition-editor';
import { RuleList } from './rule-list';
import { ValidationEditor } from './validation-editor';

const TITLES: Readonly<Record<RulesKind, string>> = {
    conditionalFormat: 'Conditional formatting',
    validation: 'Data validation',
};

type View = {
    kind: RulesKind;
    // The rule in the editor, on the sheet it was opened on. The list shows without one.
    opened?: { sheetId: string; id: string; isNew: boolean };
    // The rule whose row takes the focus once the list is back.
    focusId?: string;
};

type RulesPanelProps = {
    kind: RulesKind;
    onKindChange: (kind: RulesKind | null) => void;
    hidden: boolean;
};

export function RulesPanel({ kind, onKindChange, hidden }: RulesPanelProps) {
    const { getContext } = useContext(WorkbookContext);
    const book = useWorkbook((c) => c.book);
    const { isMobile } = useLayout();
    // The selection decides the first view only as the panel opens or its kind changes, so it is read then.
    const [view, setView] = useState(() => firstView(getContext(), kind));
    const { opened, focusId } = view;
    const title = TITLES[view.kind];

    // As the panel leaves the page, since until then its X or the discard question holds the focus.
    const refocusGrid = useCellEditorRefocus();
    useEffect(() => () => refocusGrid(), [refocusGrid]);

    const sheet = opened && book.sheet(opened.sheetId);
    const gone = opened && !(opened.isNew ? sheet : sheet?.records(view.kind).has(opened.id));
    if (gone) setView({ kind: view.kind });
    // An open editor lets go of its kind itself, as it may hold a draft.
    else if (!opened && view.kind !== kind) setView(firstView(getContext(), kind));
    // A list that comes back from under another panel takes no focus.
    else if (hidden && focusId !== undefined) setView({ ...view, focusId: undefined });

    const onAdd = () => setView(newRule(getContext(), view.kind));
    const editor = opened && {
        ...opened,
        title,
        kind: view.kind,
        wanted: kind,
        onKindChange,
        onBack: () => setView({ kind: view.kind, focusId: opened.id }),
        hidden,
    };

    return (
        <div className={cn(isMobile ? 'absolute inset-0' : 'contents', hidden && 'hidden')}>
            {editor && view.kind === 'conditionalFormat' && (
                <ConditionEditor {...editor} rule={sheet?.records('conditionalFormat').get(editor.id)} />
            )}
            {editor && view.kind === 'validation' && (
                <ValidationEditor {...editor} held={sheet?.records('validation').get(editor.id)} />
            )}
            {!editor && (
                <DetailColumn
                    width="panel"
                    rightSlot
                    title={title}
                    actions={<TooltipButton icon={Plus} tooltipText="Add rule" onClick={onAdd} />}
                    // A hidden panel leaves Esc to the one over it.
                    onClose={hidden ? undefined : () => onKindChange(null)}
                    fill
                >
                    {!hidden && (
                        <RuleList
                            kind={view.kind}
                            focusId={focusId}
                            onOpen={(id) =>
                                setView({
                                    kind: view.kind,
                                    opened: { sheetId: getContext().currentSheetId, id, isNew: false },
                                })
                            }
                            onAdd={onAdd}
                        />
                    )}
                </DetailColumn>
            )}
        </div>
    );
}

function firstView(ctx: Context, kind: RulesKind): View {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    const covered = selectedRanges(ctx).some((rect) => sheet && sheet.rulesIn(kind, rect).length > 0);
    return covered ? { kind } : newRule(ctx, kind);
}

function newRule(ctx: Pick<Context, 'currentSheetId'>, kind: RulesKind): View {
    return { kind, opened: { sheetId: ctx.currentSheetId, id: crypto.randomUUID(), isNew: true } };
}
