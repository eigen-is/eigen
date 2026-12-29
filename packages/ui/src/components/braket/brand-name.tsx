// What a wordmark such as "eigen|mail⟩" starts with: "eigen", or the name, the logo or both that the server's owner set
// on Admin's Appearance page. It is as high as the text around it, so the top bar, the login card and Space's home each
// give it their own size.

import { useBrand } from '@workspace/lib/public';
import { cn } from '../../lib/utils';

export function BrandName() {
    const { name, logo, inWords } = useBrand();
    return (
        <>
            {logo && (
                <img src={logo} alt={name ? '' : inWords} className={cn('eigen-brand-logo', name && 'mr-[0.3em]')} />
            )}
            {name}
        </>
    );
}
