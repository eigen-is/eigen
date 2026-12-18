// The Conditional formatting submenu of the Format menu: the highlight and item-selection rules that open their
// dialog, the color scale and data bar presets, Manage rules and Delete rule.

import {
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
} from '@workspace/ui/components/dropdown-menu';
import { Palette } from 'lucide-react';
import { useContext } from 'react';
import { WorkbookContext } from '../../context';
import { useDialog } from '../../hooks/useDialog';
import type { ConditionRuleType } from '../../state';
import { BAR_PRESETS, SCALE_PRESETS } from '../../state';
import { addPresetRule } from '../../state/writers/data';
import { deleteRules } from '../../state/writers/rules';
import { ConditionRules } from '../ConditionFormat/ConditionRules';
import { ManageRules } from '../ConditionFormat/ManageRules';
import { CONDITION_LABELS } from '../RulesPanel/rule-summary';

// The label is CONDITION_LABELS', so the menu row and the dialog it opens can't drift. The hint is the short text the
// row shows after the label.
type ConditionRuleItem = { type: ConditionRuleType; hint: string };

const HIGHLIGHT_CELL_RULES: ConditionRuleItem[] = [
    { type: 'greaterThan', hint: '>' },
    { type: 'lessThan', hint: '<' },
    { type: 'between', hint: '[]' },
    { type: 'equal', hint: '=' },
    { type: 'textContains', hint: '()' },
    { type: 'occurrenceDate', hint: 'YTD' },
    { type: 'duplicateValue', hint: '##' },
];

const ITEM_SELECTION_RULES: ConditionRuleItem[] = [
    { type: 'top10', hint: 'Top 10' },
    { type: 'top10_percent', hint: 'Top 10%' },
    { type: 'last10', hint: 'Last 10' },
    { type: 'last10_percent', hint: 'Last 10%' },
    { type: 'aboveAverage', hint: 'Above' },
    { type: 'belowAverage', hint: 'Below' },
];

const RULE_SUBMENUS = [
    { title: 'Highlight cell rules', rules: HIGHLIGHT_CELL_RULES },
    { title: 'Item selection rules', rules: ITEM_SELECTION_RULES },
];

const PRESET_SUBMENUS = [
    { title: 'Color scale', type: 'colorGradation', presets: SCALE_PRESETS },
    { title: 'Data bar', type: 'dataBar', presets: BAR_PRESETS },
] as const;

// The colors of a color scale from the highest value's down, or a data bar's one color. A preset never repeats a color.
function PresetSwatch({ colors }: { colors: readonly string[] }) {
    return (
        <div className="flex w-12 h-4 rounded-sm overflow-hidden border border-border">
            {colors.map((color) => (
                <div key={color} className="flex-1" style={{ backgroundColor: color }} />
            ))}
        </div>
    );
}

export function ConditionalFormattingSubmenu() {
    const { setContext } = useContext(WorkbookContext);
    const { showDialog } = useDialog();

    return (
        <DropdownMenuSub>
            <DropdownMenuSubTrigger>
                <Palette className="h-4 w-4" /> Conditional formatting
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="sheet-mousedown-cancel">
                {RULE_SUBMENUS.map(({ title, rules }) => (
                    <DropdownMenuSub key={title}>
                        <DropdownMenuSubTrigger>{title}</DropdownMenuSubTrigger>
                        <DropdownMenuSubContent className="sheet-mousedown-cancel">
                            {rules.map(({ type, hint }) => (
                                <DropdownMenuItem key={type} onClick={() => showDialog(<ConditionRules type={type} />)}>
                                    <div className="flex items-center justify-between w-full">
                                        <span>{CONDITION_LABELS[type]}</span>
                                        <span className="text-xs opacity-50 ml-4">{hint}</span>
                                    </div>
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuSubContent>
                    </DropdownMenuSub>
                ))}

                {PRESET_SUBMENUS.map(({ title, type, presets }) => (
                    <DropdownMenuSub key={title}>
                        <DropdownMenuSubTrigger>{title}</DropdownMenuSubTrigger>
                        <DropdownMenuSubContent className="sheet-mousedown-cancel">
                            {presets.map(({ label, colors }) => (
                                <DropdownMenuItem
                                    key={label}
                                    onClick={() => setContext((ctx, apply) => addPresetRule(ctx, apply, type, colors))}
                                >
                                    <PresetSwatch colors={colors} />
                                    <span>{label}</span>
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuSubContent>
                    </DropdownMenuSub>
                ))}

                <DropdownMenuSeparator />

                <DropdownMenuItem onClick={() => showDialog(<ManageRules />)}>Manage rules</DropdownMenuItem>

                <DropdownMenuSub>
                    <DropdownMenuSubTrigger>Delete rule</DropdownMenuSubTrigger>
                    <DropdownMenuSubContent className="sheet-mousedown-cancel">
                        <DropdownMenuItem
                            variant="destructive"
                            onClick={() =>
                                setContext((ctx, apply) => {
                                    const rules = ctx.book.sheet(ctx.currentSheetId)?.records('conditionalFormat');
                                    deleteRules(ctx, apply, ctx.currentSheetId, 'conditionalFormat', [
                                        ...(rules?.keys() ?? []),
                                    ]);
                                })
                            }
                        >
                            Delete sheet rules
                        </DropdownMenuItem>
                    </DropdownMenuSubContent>
                </DropdownMenuSub>
            </DropdownMenuSubContent>
        </DropdownMenuSub>
    );
}
