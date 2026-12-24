// The movement of everything Follow moves: a view that scrolls, pans or zooms, and the arrow of the person you follow.
// It is a lerp after a lerp whose step depends on the time since the last frame, so it starts and stops gently, keeps
// its speed when a new target comes in and feels the same at 60 and 120 frames a second. The numbers are pixels, or
// scaled to weigh as much, and all of them ease together. useFollow and EasedPointer step it once a frame.

type Numbers = Readonly<Record<string, number>>;

// Close enough to stop, in pixels.
const SETTLED_PX = 0.5;

export class EasedPlace {
    private shown: Numbers = {};
    private smooth: Numbers = {};
    private target: Numbers = {};

    // A bigger softness is slower and gentler.
    public constructor(private readonly softnessMs: number) {}

    public get at(): Numbers {
        return this.shown;
    }

    // Stands still at a place, whatever it moved to.
    public rest(at: Numbers): void {
        this.shown = this.smooth = this.target = at;
    }

    // A new place to move to. A number that was not there before starts at its target.
    public aim(to: Numbers): void {
        this.target = to;
        this.smooth = { ...to, ...pick(this.smooth, to) };
        this.shown = { ...to, ...pick(this.shown, to) };
    }

    // The same place is elsewhere on this screen now, such as after a picture above it loaded, so everything goes along
    // at once.
    public shift(to: Numbers): void {
        const from = this.target;
        this.aim(to);
        const moved = (now: Numbers) => mapNumbers(now, (value, key) => value + (to[key] - (from[key] ?? to[key])));
        this.smooth = moved(this.smooth);
        this.shown = moved(this.shown);
    }

    // Jumps a part of the way to the target, for one that is far.
    public skip(fraction: number): void {
        this.shown = this.smooth = mapNumbers(
            this.shown,
            (value, key) => value + (this.target[key] - value) * fraction,
        );
    }

    // One frame, `dtMs` after the last. False when nothing moved, since the target was already there.
    public step(dtMs: number): boolean {
        const { target } = this;
        if (farthest(this.shown, target) === 0 && farthest(this.smooth, target) === 0) return false;
        const k = 1 - Math.exp(-dtMs / this.softnessMs);
        const smooth = mapNumbers(this.smooth, (value, key) => value + (target[key] - value) * k);
        const shown = mapNumbers(this.shown, (value, key) => value + (smooth[key] - value) * k);
        const settled = [smooth, shown].every((now) => farthest(now, target) < SETTLED_PX);
        this.smooth = settled ? target : smooth;
        this.shown = settled ? target : shown;
        return true;
    }
}

// The biggest distance between two places over the numbers of the second.
export function farthest(from: Numbers, to: Numbers): number {
    return Math.max(0, ...Object.keys(to).map((key) => Math.abs(to[key] - (from[key] ?? to[key]))));
}

function mapNumbers(numbers: Numbers, change: (value: number, key: string) => number): Numbers {
    return Object.fromEntries(Object.entries(numbers).map(([key, value]) => [key, change(value, key)]));
}

function pick(numbers: Numbers, keys: Numbers): Numbers {
    return Object.fromEntries(Object.entries(numbers).filter(([key]) => key in keys));
}
