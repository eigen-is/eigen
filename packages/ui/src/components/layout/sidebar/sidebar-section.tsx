// One group of an app's sidebar, such as Labels or Team drives: a small heading with an optional action beside it, and
// the rows under it. While its rows load or fail to, the section shows that in their place and keeps its heading. A
// short load shows nothing. On a tablet's narrow rail it is condensed and shows its action without the heading.

import type { ReactNode } from 'react';
import { cn } from '../../../lib/utils';
import { EigenLoader } from '../../braket/eigen-loader';

type SidebarSectionProps = {
    title?: string;
    action?: ReactNode;
    children?: ReactNode;
    condensed?: boolean;
    className?: string;
    loading?: boolean;
    error?: string;
};

export function SidebarSection({
    title,
    action,
    children,
    condensed = false,
    className,
    loading = false,
    error,
}: SidebarSectionProps) {
    const heading = condensed ? undefined : title;
    return (
        <div className={cn('pt-3 pb-1', className)}>
            {(heading || action) && (
                <div
                    className={cn('flex items-center mb-1.5 px-2.5', condensed ? 'justify-center' : 'justify-between')}
                >
                    {heading && <h3 className="eigen-section-label">{heading}</h3>}
                    {action}
                </div>
            )}
            {loading ? (
                <div className="eigen-late flex justify-center py-4">
                    <EigenLoader />
                </div>
            ) : error ? (
                <p className="px-2.5 py-2 text-sm text-center text-destructive">{error}</p>
            ) : (
                <div className="space-y-0.5">{children}</div>
            )}
        </div>
    );
}
