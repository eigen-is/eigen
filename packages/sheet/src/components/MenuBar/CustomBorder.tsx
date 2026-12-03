// The Custom border submenu of Format > Borders: a border color and a line style, each style drawn as a short line.
// Every pick hands both to onPick and keeps the menu open, so the color and the style can be set in turn.

import {
    DropdownMenuItem,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
} from '@workspace/ui/components/dropdown-menu';
import { ColorPickerMenuItem } from '@workspace/ui/components/media';
import { useState } from 'react';

// Each `text` is a BORDER_STYLES ordinal. Double (7) and slantDashDot (12) have no single-stroke line to draw, so
// they are not offered.
const BORDER_STYLE_PREVIEWS = [
    { text: '1', strokeDasharray: '1,0', strokeWidth: '1' },
    { text: '2', strokeDasharray: '1,5', strokeWidth: '1' },
    { text: '3', strokeDasharray: '2,5', strokeWidth: '2' },
    { text: '4', strokeDasharray: '5,5', strokeWidth: '2' },
    { text: '5', strokeDasharray: '20,5,5,10,5,5', strokeWidth: '2' },
    { text: '6', strokeDasharray: '20,5,5,5,5,10,5,5,5,5', strokeWidth: '2' },
    { text: '8', strokeDasharray: '2,0', strokeWidth: '2' },
    { text: '9', strokeDasharray: '3,5', strokeWidth: '3' },
    { text: '10', strokeDasharray: '20,5,5,10,5,5', strokeWidth: '3' },
    { text: '11', strokeDasharray: '5,5,5,5,20,5,5,5,5,10', strokeWidth: '3' },
    { text: '13', strokeDasharray: '2,0', strokeWidth: '3' },
];

export function CustomBorder({ onPick }: { onPick: (color: string, style: string) => void }) {
    const [color, setColor] = useState('#000000');
    const [style, setStyle] = useState('1');
    const preview = BORDER_STYLE_PREVIEWS.find((s) => s.text === style);

    return (
        <>
            <ColorPickerMenuItem
                label="Border color"
                value={color}
                showReset={false}
                keepMenuOpen
                contentClassName="sheet-mousedown-cancel"
                onChange={(picked) => {
                    setColor(picked);
                    onPick(picked, style);
                }}
            />

            <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                    <div className="flex items-center gap-2 w-full">
                        <span>Border style</span>
                        <svg className="ml-auto" height="6" width="50">
                            <g fill="none" stroke="currentColor" strokeWidth={preview?.strokeWidth ?? '1'}>
                                <path strokeDasharray={preview?.strokeDasharray ?? '1,0'} d="M0 3 l50 0" />
                            </g>
                        </svg>
                    </div>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                    <DropdownMenuItem
                        onSelect={(e) => e.preventDefault()}
                        onClick={() => {
                            setStyle('1');
                            onPick(color, '1');
                        }}
                    >
                        Default
                    </DropdownMenuItem>
                    {BORDER_STYLE_PREVIEWS.map((item) => (
                        <DropdownMenuItem
                            key={item.text}
                            onSelect={(e) => e.preventDefault()}
                            onClick={() => {
                                setStyle(item.text);
                                onPick(color, item.text);
                            }}
                        >
                            <svg height="10" width="80">
                                <g fill="none" stroke="currentColor" strokeWidth={item.strokeWidth}>
                                    <path strokeDasharray={item.strokeDasharray} d="M0 5 l80 0" />
                                </g>
                            </svg>
                        </DropdownMenuItem>
                    ))}
                </DropdownMenuSubContent>
            </DropdownMenuSub>
        </>
    );
}
