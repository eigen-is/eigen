// The live pointer of a collaborator: an arrow with their name chip below right of its tip. The host, such as the
// canvas's CursorLayer, puts it with its top-left corner on the peer's point, and this owns only what is drawn there. The
// chip is the shared PresenceLabel, so a name reads the same here as at a text caret and over a sheet.

import { PresenceLabel } from './presence-label';

export function CollabPointer({ color, name }: { color: string; name: string }) {
    return (
        // A canvas scales the layer around it while it zooms, and sets the inverse here. Elsewhere there is none.
        <div className="relative origin-top-left" style={{ scale: 'var(--chrome-unscale, none)' }}>
            <CollabCursorGlyph color={color} />
            <div className="absolute left-3 top-3">
                <PresenceLabel color={color} name={name} />
            </div>
        </div>
    );
}

function CollabCursorGlyph({ color }: { color: string }) {
    return (
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden className="drop-shadow-sm">
            <path
                d="M1 1L1 12L4 9L6.5 14L8.5 13L6 8L10 8L1 1Z"
                fill={color}
                stroke="white"
                strokeWidth="1"
                strokeLinejoin="round"
            />
        </svg>
    );
}
