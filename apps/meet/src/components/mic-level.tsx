// The bar under a microphone button that moves with your voice, so "can you hear me?" has an answer on screen, both on
// "Ready to join?" and in the call. It writes the DOM itself, since a render per frame would be wasteful.

import type { LocalAudioTrack } from 'livekit-client';
import { createAudioAnalyser } from 'livekit-client';
import { useEffect, useRef } from 'react';

export function MicLevel({ track }: { track: LocalAudioTrack }) {
    const ref = useRef<HTMLSpanElement>(null);
    useEffect(() => {
        const { calculateVolume, cleanup } = createAudioAnalyser(track);
        const timer = setInterval(() => {
            ref.current?.style.setProperty('width', `${Math.min(100, Math.round(calculateVolume() * 200))}%`);
        }, 100);
        return () => {
            clearInterval(timer);
            void cleanup();
        };
    }, [track]);
    return (
        <span aria-hidden="true" className="absolute -bottom-1 left-1/2 h-1 w-8 -translate-x-1/2 rounded-full bg-muted">
            <span ref={ref} data-testid="mic-level" className="block h-full w-0 rounded-full bg-success" />
        </span>
    );
}
