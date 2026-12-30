// A card's color is a choice: a submenu of the card colors, the card's checked.
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import { EIGEN_STICKIES_COLORS } from '@workspace/lib/constants';
import { testRef } from '@workspace/lib/test/reference';
import { installHappyDom } from '../../happy-dom';
import { checkRows, clickRow, menuRows, openSubmenu, renderOpenMenu } from '../../menu-rows';

installHappyDom();

const realAuth = { ...(await import('@workspace/lib/auth')) };
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useMyReference: () => testRef('me'.padEnd(32, '0')) }));
afterAll(() => mock.module('@workspace/lib/auth', () => realAuth));

const { createElement } = await import('react');
const { CommentMenuItems } = await import('../../../components/comments/comment-menu-items');

let unmount = async () => {};
afterEach(() => unmount());

const [first, second] = EIGEN_STICKIES_COLORS[0];

test("Card color checks the card's color and a pick recolors the card", async () => {
    const onChangeColor = mock((_id: string, _color: string) => {});
    const card = { id: 'card-1', title: 'Plan', description: '', color: second.value, chatName: 'plan.eigenchat' };
    ({ unmount } = await renderOpenMenu(
        createElement(CommentMenuItems, { item: { card, entry: undefined }, noun: 'card', onChangeColor }),
    ));
    expect(menuRows()).toEqual(['Card color']);
    await openSubmenu('Card color');
    expect(checkRows().slice(0, 2)).toEqual([
        [first.name, 'false'],
        [second.name, 'true'],
    ]);
    await clickRow(first.name);
    expect(onChangeColor.mock.calls).toEqual([['card-1', first.value]]);
});
