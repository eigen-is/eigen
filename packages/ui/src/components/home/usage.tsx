// How much storage a Home uses: a total, a fill bar and the split between Drive and the home's other data. A sidebar
// shows the signed-in user's own, such as Drive's always and Mail's only as a warning when the quota is nearly full.
// Other surfaces, such as an admin's user detail, draw it from data they already hold.

import { formatFileSize } from '@workspace/lib/format';
import { useHomeSize } from '@workspace/lib/home';
import { useHomeDataLabel } from '@workspace/lib/public';
import type { HomeSizeResponse } from '@workspace/lib/types/settings';
import { Progress } from '@workspace/ui/components/progress';
import { cn } from '@workspace/ui/lib/utils';
import { useState } from 'react';
import { EigenLoader } from '../braket/eigen-loader';

type StorageUsageProps = {
    className?: string;
    condensed?: boolean;
    onlyWhenNearlyFull?: boolean;
};

const NEARLY_FULL = 0.85;

export function StorageUsage({ className, condensed = false, onlyWhenNearlyFull = false }: StorageUsageProps) {
    const { data: storageData, isLoading: storageLoading } = useHomeSize();
    const [showDetails, setShowDetails] = useState(false);
    const homeDataLabel = useHomeDataLabel();

    const totalUsed = storageData?.total.used ?? 0;
    const totalMax = storageData?.total.max ?? 0;
    const ratio = usageRatio({ used: totalUsed, max: totalMax });
    if (onlyWhenNearlyFull && ratio <= NEARLY_FULL) return null;

    return (
        <button
            type="button"
            aria-expanded={showDetails}
            // Relative keeps the word only a screen reader reads inside the sidebar's scroll, or it scrolls the page.
            className={cn('relative w-full text-left py-3 select-none cursor-pointer', className)}
            onClick={() => setShowDetails(!showDetails)}
        >
            <div>
                {condensed ? (
                    <span className="sr-only">Storage</span>
                ) : (
                    <div className="flex justify-between items-center mb-1">
                        <span className="text-xs font-normal text-muted-foreground">Storage</span>
                        <span className="text-xs text-muted-foreground">
                            {storageLoading ? (
                                <EigenLoader className="eigen-late" />
                            ) : storageData ? (
                                `${formatFileSize(totalUsed)} / ${formatFileSize(totalMax)}`
                            ) : (
                                'Unknown'
                            )}
                        </span>
                    </div>
                )}
                <Progress
                    aria-label="Storage"
                    value={storageData ? ratio * 100 : null}
                    indicatorClassName={getStorageUsageColor(ratio)}
                    className="h-1.5"
                />
            </div>

            <div
                className={cn(
                    'overflow-hidden transition-all duration-300 ease-in-out',
                    showDetails && !condensed ? 'max-h-36 opacity-100' : 'max-h-0 opacity-0',
                )}
            >
                {storageData && (
                    <div className="space-y-2 mt-2 text-xs">
                        <div className="flex justify-between">
                            <span className="text-muted-foreground">{homeDataLabel}</span>
                            <span>{formatFileSize(storageData.homeData.used)}</span>
                        </div>
                        <div className="flex justify-between">
                            <span className="text-muted-foreground">Drive</span>
                            <span>{formatFileSize(storageData.drive.default.used)}</span>
                        </div>
                    </div>
                )}
            </div>
        </button>
    );
}

export function StorageUsageBars({ data, className }: { data: HomeSizeResponse; className?: string }) {
    const ratio = usageRatio(data.total);
    const homeDataLabel = useHomeDataLabel();

    return (
        <div className={cn('space-y-3', className)}>
            <div>
                <div className="flex justify-between text-sm mb-1">
                    <span className="text-muted-foreground">Total</span>
                    <span>
                        {formatFileSize(data.total.used)} / {formatFileSize(data.total.max)}
                    </span>
                </div>
                <Progress
                    aria-label="Storage"
                    value={ratio * 100}
                    indicatorClassName={getStorageUsageColor(ratio)}
                    className="h-1.5"
                />
            </div>
            <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Drive</span>
                <span>{formatFileSize(data.drive.default.used)}</span>
            </div>
            <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">{homeDataLabel}</span>
                <span>{formatFileSize(data.homeData.used)}</span>
            </div>
        </div>
    );
}

// The fill bar turns amber past 65% of the quota and red once it is nearly full.
function getStorageUsageColor(ratio: number) {
    if (ratio > NEARLY_FULL) return 'bg-destructive';
    if (ratio > 0.65) return 'bg-warning';
    return '';
}

// A lowered quota leaves usage above it, and Progress must not pass 100%. No quota reads as empty.
function usageRatio(total: { used: number; max: number }) {
    return total.max > 0 ? Math.min(total.used / total.max, 1) : 0;
}
