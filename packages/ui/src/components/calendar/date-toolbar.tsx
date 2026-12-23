// The toolbar above a view of some days: Today and the days' title at the left, previous and next with the view choice at
// the right, away from a phone's back. On a phone, Today folds into a kebab menu and there is no view choice. Calendar's
// views and Meet's start page draw it, and each decides what a press shows.

import { Button } from '@workspace/ui/components/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from '@workspace/ui/components/dropdown-menu';
import { useLayout } from '@workspace/ui/components/layout/app';
import { KebabTrigger, Toolbar, ToolbarTitle, TooltipButton } from '@workspace/ui/components/layout/toolbar';
import { OptionSelect } from '@workspace/ui/components/option-select';
import { ChevronLeft, ChevronRight } from 'lucide-react';

type DateToolbarProps<T extends string> = {
    title: string;
    view: T;
    views: readonly { value: T; label: string }[];
    onView: (view: T) => void;
    onToday: () => void;
    onStep: (direction: 1 | -1) => void;
};

export function DateToolbar<T extends string>({ title, view, views, onView, onToday, onStep }: DateToolbarProps<T>) {
    const { isMobile } = useLayout();
    const step = views.find(({ value }) => value === view)?.label.toLowerCase();
    return (
        <Toolbar>
            <div className="flex items-center gap-2">
                {!isMobile && (
                    <Button variant="outline" size="sm" onClick={onToday}>
                        Today
                    </Button>
                )}
                <ToolbarTitle>{title}</ToolbarTitle>
            </div>

            <div className="flex items-center gap-2">
                <div className="flex items-center">
                    <TooltipButton icon={ChevronLeft} tooltipText={`Previous ${step}`} onClick={() => onStep(-1)} />
                    <TooltipButton icon={ChevronRight} tooltipText={`Next ${step}`} onClick={() => onStep(1)} />
                </div>
                {isMobile ? (
                    <DropdownMenu>
                        <KebabTrigger title="View options" />
                        <DropdownMenuContent align="end">
                            <DropdownMenuItem onClick={onToday}>Today</DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                ) : (
                    <OptionSelect
                        aria-label="View"
                        value={view}
                        onChange={onView}
                        options={views}
                        className="w-28 h-8"
                    />
                )}
            </div>
        </Toolbar>
    );
}
