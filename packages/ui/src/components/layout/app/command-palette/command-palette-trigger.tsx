// The topbar's way into the command palette: a search pill with its shortcut from md up, a search icon below. Both
// take the top bar's own colors, as NotificationBell and AppSwitcher do. Topbar renders it everywhere, but the public
// site, such as the blog and Support, mounts no CommandPaletteProvider, and without one it renders nothing.

import { useOptionalCommandPalette } from '@workspace/lib/command-palette';
import { hotkeyLabel } from '@workspace/lib/hotkey-label';
import { useIsDesktop } from '@workspace/lib/media';
import { Button } from '@workspace/ui/components/button';
import { Kbd } from '@workspace/ui/components/kbd';
import { Tooltip, TooltipContent, TooltipTrigger } from '@workspace/ui/components/tooltip';
import { cn } from '@workspace/ui/lib/utils';
import { Search } from 'lucide-react';

export function CommandPaletteTrigger({ documentTitle }: { documentTitle?: string }) {
    const palette = useOptionalCommandPalette();
    const isDesktop = useIsDesktop();
    if (!palette) return null;
    const { setOpen } = palette;
    return (
        <>
            <button
                type="button"
                onClick={() => setOpen(true)}
                className={cn(
                    'hidden md:flex items-center gap-2 rounded-md border px-3 h-8',
                    'border-[var(--topbar-pill-border)] bg-[var(--topbar-pill-bg)] text-[var(--topbar-pill-fg)]',
                    'text-sm hover:bg-[var(--topbar-pill-hover-bg)] hover:text-[var(--topbar-pill-hover-fg)] transition-colors',
                    'min-w-xs lg:min-w-md max-w-md',
                )}
            >
                <Search className="h-4 w-4 shrink-0" />
                <span className="flex-1 text-left truncate min-w-0">{documentTitle || 'Search and jump anywhere'}</span>
                {isDesktop && <Kbd className="shrink-0">{hotkeyLabel('Mod+K')}</Kbd>}
            </button>
            <Tooltip>
                <TooltipTrigger asChild>
                    <Button
                        variant="ghost"
                        size="icon"
                        aria-label="Search"
                        onClick={() => setOpen(true)}
                        className="md:hidden h-8 w-8 text-[var(--topbar-icon)] hover:bg-[var(--topbar-icon-hover-bg)] hover:text-[var(--topbar-icon-hover-fg)]"
                    >
                        <Search className="h-4 w-4" />
                    </Button>
                </TooltipTrigger>
                <TooltipContent>Search</TooltipContent>
            </Tooltip>
        </>
    );
}
