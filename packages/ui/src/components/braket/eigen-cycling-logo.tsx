// The large wordmark of the start page and the landing page. It starts with the server's own name or logo in the
// foreground color and cycles through every enabled app, whose name and bra-ket have the app's color, as in the top
// bar's AppLogo. Size and spacing come from `className`.

import { useEnabledApps } from '@workspace/lib/public';
import { useEffect, useState } from 'react';
import { cn } from '../../lib/utils';
import { Bar } from './bar';
import { BrandName } from './brand-name';
import { Ket } from './ket';

type EigenCyclingLogoProps = {
    className?: string;
};

const CYCLE_MS = 2000;

export function EigenCyclingLogo({ className }: EigenCyclingLogoProps) {
    const shown = useEnabledApps();
    const [appIndex, setAppIndex] = useState(0);
    const app = shown[appIndex % shown.length];

    useEffect(() => {
        const interval = setInterval(() => {
            setAppIndex((prev) => prev + 1);
        }, CYCLE_MS);
        return () => clearInterval(interval);
    }, []);

    return (
        <div className={cn('select-none', className)}>
            <span className="text-foreground font-medium">
                <BrandName />
            </span>
            <span className="font-normal" style={{ color: app.color }}>
                <Bar />
                {app.name.toLowerCase()}
                <Ket />
            </span>
        </div>
    );
}
