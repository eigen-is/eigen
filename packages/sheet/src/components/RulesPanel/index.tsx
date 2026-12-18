// The panel beside the grid that lists a sheet's conditional formats or its data-validation rules, with a button that
// adds one. The host mounts it in the Workbook's right slot and says which kind it shows. While hidden, as under a
// panel that covers it, it stays mounted and draws nothing. On a phone it covers the workbook.

import { DetailColumn, useLayout } from '@workspace/ui/components/layout/app';
import { TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { cn } from '@workspace/ui/lib/utils';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import type { RulesKind } from '../../state';
import { RuleList } from './rule-list';

const TITLES: Readonly<Record<RulesKind, string>> = {
    conditionalFormat: 'Conditional formatting',
    validation: 'Data validation',
};

type RulesPanelProps = {
    kind: RulesKind;
    onKindChange: (kind: RulesKind | null) => void;
    hidden: boolean;
};

export function RulesPanel({ kind, onKindChange, hidden }: RulesPanelProps) {
    const { isMobile } = useLayout();
    // The rule the panel edits, or a new one.
    const [, setOpened] = useState<{ id: string } | 'new'>();
    const onAdd = () => setOpened('new');

    return (
        <div className={cn(isMobile ? 'absolute inset-0' : 'contents', hidden && 'hidden')}>
            <DetailColumn
                width="panel"
                rightSlot
                title={TITLES[kind]}
                actions={<TooltipButton icon={Plus} tooltipText="Add rule" onClick={onAdd} />}
                // A hidden panel leaves Esc to the one over it.
                onClose={hidden ? undefined : () => onKindChange(null)}
                fill
            >
                {!hidden && <RuleList kind={kind} onOpen={(id) => setOpened({ id })} onAdd={onAdd} />}
            </DetailColumn>
        </div>
    );
}
