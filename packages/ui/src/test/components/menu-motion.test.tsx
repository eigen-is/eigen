// A menu shows at once as it opens, with no fade, zoom or slide in, and still fades as it closes. A bar menu and a
// submenu have no fade at all. happy-dom runs no animation, so this pins the classes. A dialog keeps its opening fade.
import { expect, test } from 'bun:test';
import { installHappyDom } from '../happy-dom';
import { renderInDocument } from '../render-in-document';

installHappyDom();

const { Dialog, DialogContent, DialogTitle } = await import('../../components/dialog');
const { DropdownMenu, DropdownMenuContent, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuTrigger } =
    await import('../../components/dropdown-menu');
const { Menubar, MenubarContent, MenubarMenu, MenubarTrigger } = await import('../../components/menubar');
const { NavigationMenu, NavigationMenuContent, NavigationMenuItem, NavigationMenuList } = await import(
    '../../components/navigation-menu'
);
const { Popover, PopoverContent, PopoverTrigger } = await import('../../components/popover');
const { Select, SelectContent, SelectTrigger } = await import('../../components/select');

const dropdown = (
    <DropdownMenu open>
        <DropdownMenuTrigger />
        <DropdownMenuContent>
            <DropdownMenuSub open>
                <DropdownMenuSubContent />
            </DropdownMenuSub>
        </DropdownMenuContent>
    </DropdownMenu>
);

test.each([
    ['dropdown-menu-content', dropdown, false, true],
    ['dropdown-menu-sub-content', dropdown, false, false],
    [
        'menubar-content',
        <Menubar key="menubar" value="file">
            <MenubarMenu value="file">
                <MenubarTrigger />
                <MenubarContent />
            </MenubarMenu>
        </Menubar>,
        false,
        false,
    ],
    [
        'navigation-menu-content',
        <NavigationMenu key="navigation" value="apps">
            <NavigationMenuList>
                <NavigationMenuItem value="apps">
                    <NavigationMenuContent />
                </NavigationMenuItem>
            </NavigationMenuList>
        </NavigationMenu>,
        false,
        true,
    ],
    [
        'popover-content',
        <Popover key="popover" open>
            <PopoverTrigger />
            <PopoverContent />
        </Popover>,
        false,
        true,
    ],
    [
        'select-content',
        <Select key="select" open>
            <SelectTrigger />
            <SelectContent>{null}</SelectContent>
        </Select>,
        false,
        true,
    ],
    [
        'dialog-content',
        <Dialog key="dialog" open>
            <DialogContent aria-describedby={undefined}>
                <DialogTitle />
            </DialogContent>
        </Dialog>,
        true,
        true,
    ],
])('%s: motion as it opens and as it closes', async (slot, element, opens, closes) => {
    await renderInDocument(element);
    const classes = document.querySelector(`[data-slot="${slot}"]`)?.className;
    expect(classes?.includes('animate-in')).toBe(opens);
    expect(classes?.includes('slide-in')).toBe(false);
    expect(classes?.includes('animate-out')).toBe(closes);
});
