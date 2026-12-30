// How full a Home's two storage budgets are: its home data (mail, contacts and calendar together) and its Drive. A
// sidebar shows the signed-in user's own as one bar for the budget its app asks for, such as Drive's always and
// Mail's only as a warning when that budget is nearly full, and a click lists both. A tablet's narrow sidebar has room
// for the bar alone. Other surfaces, such as an admin's user detail, draw a bar for each from data they already hold.

import { formatFileSize } from '@workspace/lib/format';
import { useHomeSize } from '@workspace/lib/home';
import { useHomeDataLabel } from '@workspace/lib/public';
import type { HomeSizeResponse } from '@workspace/lib/types/settings';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@workspace/ui/components/collapsible';
import { Progress } from '@workspace/ui/components/progress';
import { cn } from '@workspace/ui/lib/utils';
import { EigenLoader } from '../braket/eigen-loader';

type StorageUsageProps = {
    budget: 'homeData' | 'drive';
    className?: string;
    condensed?: boolean;
    onlyWhenNearlyFull?: boolean;
};

type Usage = HomeSizeResponse['homeData'];

const NEARLY_FULL = 0.85;

export function StorageUsage({ budget, className, condensed = false, onlyWhenNearlyFull = false }: StorageUsageProps) {
    const { data: storageData, isLoading: storageLoading } = useHomeSize();
    const homeDataLabel = useHomeDataLabel();

    const usage = budget === 'drive' ? storageData?.drive.default : storageData?.homeData;
    const ratio = usage ? usageRatio(usage) : 0;
    if (onlyWhenNearlyFull && ratio <= NEARLY_FULL) return null;

    const bar = (
        <Progress
            aria-label="Storage"
            value={usage ? ratio * 100 : null}
            // Condensed, no text beside the bar gives a screen reader the numbers.
            getValueLabel={condensed && usage ? () => formatUsage(usage) : undefined}
            indicatorClassName={getStorageUsageColor(ratio)}
            className="h-1.5"
        />
    );
    if (condensed) return <div className={cn('py-3', className)}>{bar}</div>;

    return (
        <Collapsible className={cn('pb-1', className)}>
            <CollapsibleTrigger className="block w-full select-none pt-3 pb-2 text-left">
                <div className="flex justify-between items-center mb-1">
                    <span className="text-xs font-normal text-muted-foreground">Storage</span>
                    <span className="text-xs text-muted-foreground">
                        {storageLoading ? (
                            <EigenLoader className="eigen-late" />
                        ) : usage ? (
                            formatUsage(usage)
                        ) : (
                            'Unknown'
                        )}
                    </span>
                </div>
                {bar}
            </CollapsibleTrigger>
            <CollapsibleContent>
                {storageData && (
                    <div className="space-y-2 pb-2 text-xs">
                        <div>
                            <div className="text-muted-foreground">{homeDataLabel}</div>
                            <div>{formatUsage(storageData.homeData)}</div>
                        </div>
                        <div>
                            <div className="text-muted-foreground">Drive</div>
                            <div>{formatUsage(storageData.drive.default)}</div>
                        </div>
                    </div>
                )}
            </CollapsibleContent>
        </Collapsible>
    );
}

export function StorageUsageBars({ data }: { data: HomeSizeResponse }) {
    const homeDataLabel = useHomeDataLabel();

    return (
        <div className="space-y-3">
            <UsageBar label={homeDataLabel} usage={data.homeData} />
            <UsageBar label="Drive" usage={data.drive.default} />
        </div>
    );
}

function UsageBar({ label, usage }: { label: string; usage: Usage }) {
    const ratio = usageRatio(usage);

    return (
        <div>
            <div className="flex justify-between text-sm mb-1">
                <span className="text-muted-foreground">{label}</span>
                <span>{formatUsage(usage)}</span>
            </div>
            <Progress
                aria-label={label}
                value={ratio * 100}
                indicatorClassName={getStorageUsageColor(ratio)}
                className="h-1.5"
            />
        </div>
    );
}

function formatUsage({ used, max }: Usage) {
    return `${formatFileSize(used)} / ${formatFileSize(max)}`;
}

// The fill bar turns amber past 65% of the quota and red once it is nearly full.
function getStorageUsageColor(ratio: number) {
    if (ratio > NEARLY_FULL) return 'bg-destructive';
    if (ratio > 0.65) return 'bg-warning';
    return '';
}

// A lowered quota leaves usage above it, and Progress must not pass 100%. No quota reads as empty.
function usageRatio({ used, max }: Usage) {
    return max > 0 ? Math.min(used / max, 1) : 0;
}
