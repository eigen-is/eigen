// Draws the look the server's owner set on Admin's Appearance page, on every page with a top bar: first the CSS of the
// settings, then the owner's own. It sits in the body, after the stylesheets, and in no cascade layer, so it wins over
// Eigen's classes and Tailwind's utilities alike. Each is a tag of its own, so a brace the owner forgot to close leaves
// the settings alone.

import { usePublicConfig } from '@workspace/lib/public';
import { appearanceCss } from '../../../lib/appearance-css';

export function AppearanceStyle({ customCss }: { customCss: boolean }) {
    const { data } = usePublicConfig();
    if (!data) return null;
    return (
        <>
            <style>{appearanceCss(data.appearance)}</style>
            {customCss && <style>{data.appearance.css}</style>}
        </>
    );
}
