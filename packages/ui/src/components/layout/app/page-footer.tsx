// The end of a form on a page: a line, and the form's buttons below it at the right, the main one last. PageForm draws
// it with its Save, and a step of a page with buttons of its own, such as Back in Space's two-factor setup, draws it
// itself.

import type { ReactNode } from 'react';
import { Separator } from '../../separator';

export function PageFooter({ children }: { children: ReactNode }) {
    return (
        <>
            <Separator />
            <div className="flex flex-wrap items-center justify-end gap-2">{children}</div>
        </>
    );
}
