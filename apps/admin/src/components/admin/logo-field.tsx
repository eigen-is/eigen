// The logo row of Admin's Appearance page: the logo the form holds, a button that picks another file and one that
// removes it. The file stays in the form as a data URL until the page saves. One of a kind the server doesn't take, or
// too big to go along with every page, is refused under the buttons.

import { LOGO_MAX_KB, LOGO_TYPES } from '@workspace/lib/constants/appearance';
import { Button } from '@workspace/ui/components/button';
import { FieldError } from '@workspace/ui/components/field';
import { SettingRow } from '@workspace/ui/components/layout/app';
import { useRef, useState } from 'react';

export function LogoField({ logo, onChange }: { logo: string; onChange: (logo: string) => void }) {
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [error, setError] = useState('');

    const pick = async (file: File) => {
        const refusal = refusalOf(file);
        setError(refusal);
        if (!refusal) onChange(await dataUrlOf(file));
    };

    return (
        <SettingRow label="Logo" description={`An SVG, PNG or WebP of at most ${LOGO_MAX_KB} KB.`}>
            <div className="flex flex-col gap-2 @xl:items-end">
                <div className="flex items-center gap-2">
                    {logo && <img src={logo} alt="The logo" className="h-9 max-w-32 object-contain" />}
                    <Button variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}>
                        {logo ? 'Replace' : 'Upload'}
                    </Button>
                    {logo && (
                        <Button variant="outline" size="sm" onClick={() => onChange('')}>
                            Remove
                        </Button>
                    )}
                </div>
                <FieldError>{error}</FieldError>
            </div>
            <input
                ref={fileInputRef}
                type="file"
                accept={LOGO_TYPES.join(',')}
                aria-label="Logo file"
                className="hidden"
                onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (file) pick(file);
                }}
            />
        </SettingRow>
    );
}

function refusalOf(file: File): string {
    if (!LOGO_TYPES.some((type) => type === file.type)) return 'Use an SVG, PNG or WebP';
    return file.size > LOGO_MAX_KB * 1024 ? `Use a file of at most ${LOGO_MAX_KB} KB` : '';
}

async function dataUrlOf(file: File): Promise<string> {
    const bytes = new Uint8Array(await file.arrayBuffer());
    return `data:${file.type};base64,${btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))}`;
}
