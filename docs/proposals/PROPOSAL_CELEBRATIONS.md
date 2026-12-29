# Proposal: Celebrations

This proposal adds small surprises to Eigen: a cheering stick figure now and then when you finish something, and a still one in the apps' empty states.

**Status:** not started. It builds on `useCelebrate`, the confetti burst on a finished checklist and its setting, which [STICKIES.md](../STICKIES.md#ticking-the-last-box-of-a-checklist-celebrates-now-and-then) describes.

> **TLDR**: A celebration fires only for your own click, only now and then, and never for a teammate's edit. It can show a stick figure from the clipart catalog ([PROPOSAL_CLIPART.md](PROPOSAL_CLIPART.md)) instead of confetti, and the same figures sit in the apps' empty states, which is where a new user meets them first. The personal setting that turns the confetti off turns every celebration off. No package, no new route, no migration.

## Why

A board card already shows a progress bar and a `3/5` count for its task list (`CardTile`, `packages/ui/src/components/cards/card-tile.tsx`). You watch it fill up, and a small reward when it's full makes Eigen feel a bit warmer than an admin tool.

The apps that do this well (Asana's flying unicorn, Apple's activity rings, Things' checkbox) share a few habits. The reward lands on the click that earned it. It is rare enough to stay a surprise. And it is easy to switch off. The ones that go wrong (Duolingo's streak guilt) turn it into points and pressure. This proposal copies the first group and avoids the second.

## Non-goals

- Points, streaks, badges, levels or leaderboards. Celebrations are private and never compare people.
- Sound.
- An admin or team setting. If a customer asks to turn it off for a whole organization, that is a one-line addition then.
- Celebrations for something another person did.
- Seasonal decorations. Not everyone celebrates the same holidays, and Eigen doesn't know where a user lives.
- A mascot that talks or interrupts, as Clippy did. A figure never speaks, never moves on its own and never covers the page.

## The rules

1. **Only your own action.** A celebration fires from the click that completed something, in your tab. An edit that arrives from a teammate, a page load or a refetch never fires one.
2. **Only now and then.** Something that just happens to be complete, like a checklist, celebrates with a chance of one in three. A goal you set yourself (the word goal under Later) always celebrates, because you asked for it.
3. **Once per completion.** The chance is rolled once per dialog opening. Unticking and re-ticking the last box in the same dialog does nothing, so it can't be farmed.
4. **Reduced motion is respected.** With `prefers-reduced-motion: reduce`, there is no burst and no hop. The ticked box gives a short glow instead.
5. **One switch.** The personal setting **Celebrations** turns everything off.

## Design

### Stick people from the clipart catalog

Once the clipart catalog exists, a celebration can be a stick figure instead of confetti: one of the catalog's celebrating poses (cheering, jumping, holding a trophy). It is drawn with `renderClipartSvg` at roughness 1 and a fresh random seed, so the hand-drawn jitter is different every time. It pops up next to what you clicked, hops once and fades out after about two seconds. The whole SVG moves with a CSS transform; the limbs don't animate.

When a celebration fires, it is usually confetti. About one in four is a stick figure. This waits on Phase 2 of [PROPOSAL_CLIPART.md](PROPOSAL_CLIPART.md), which adds `layoutClipart` and the stick-people category.

### Stick figures in the empty states

Every app draws an empty view through one component, `EmptyState` (`packages/ui/src/components/layout/app/empty-state.tsx`), which takes an `icon`. A stick figure with one prop goes there, saying what the view is about:

| Empty view | Figure |
|---|---|
| Mail, an empty inbox | Feet up on an empty desk. This is the calm inbox zero: no party, and no trigger to write, since the empty view is the moment |
| A search with no results | The detective with a magnifying glass, shrugging |
| Drive, the Trash | Sweeping with a broom |
| Drive, an empty folder | Holding Schrödinger's box: closed, a question mark on its side, so nobody knows whether anything is in it. It goes with `EmptyState`'s own default line, "Within this void, all possibilities are yet unobserved." |
| Contacts or Chat with nobody in it yet | Waving |

These are illustrations, not celebrations, so the rules above don't apply. A figure is still, and the same each time: its seed comes from the view's name, so it doesn't jitter on a re-render. The Celebrations switch leaves them on. A fresh install is nothing but empty views, so this is the first thing a new user sees of Eigen's character.

### More triggers

Each follows the rules: your own action, in your tab.

- **Setup is done.** The first sign-in of the admin who ran `./eigen setup` shows a figure cutting a ribbon. Once ever, and always, since it can only happen once: a `UserSettings` flag remembers it, through the existing settings route.
- **The last open comment is resolved.** Resolving a thread that leaves the document with no open threads: a figure dusting off their hands. One in three.
- **The board is done.** A card moved into the last column that leaves the other columns empty. One in three.

## Later

- **Docs word goal.** The word-count dialog (`apps/docs/src/components/docs/word-count-dialog.tsx`) gets an optional goal, and the toolbar shows a thin progress ring. Crossing the goal always celebrates.
- **Scripts.** The buttons that run a script in an app ([PROPOSAL_SCRIPTING_PLATFORM.md](PROPOSAL_SCRIPTING_PLATFORM.md#later)) get a `celebrate` action with no parameters beyond a closed list of effects. A triggered run has no tab, so its celebration travels as a notification and the open tab shows it. This is how "celebrate when this person answers my mail" would work, once event triggers exist.

## Phases

| | Phase | Delivers | Size |
|---|---|---|---|
| **1** | Stick figures in the empty states | Needs clipart Phase 2 and the four calm poses | S |
| **2** | Stick figure celebrations and the three triggers under More triggers | Needs Phase 1's figures | S–M |
| **3** | Docs word goal | Goal, progress ring, celebration | S–M |

## Open questions

1. Is one in three right? Too rare and nobody finds it; too often and it becomes noise. Easy to tune.
2. Should the very first completion on a device always celebrate, so people learn it exists? That needs a `localStorage` flag.
