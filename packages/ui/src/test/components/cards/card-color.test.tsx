// A card in a color is drawn by the one shared color surface on the board and open: the tile and the opened body share
// its stripe and dark-mode wash, and differ only in the light fill, a small tile stronger than a large reading panel.
import { expect, mock, test } from 'bun:test';
import { eigenColor } from '@workspace/lib/constants/colors';
import { installHappyDom } from '../../happy-dom';
import { renderInDocument } from '../../render-in-document';

installHappyDom();

const realAuth = await import('@workspace/lib/auth');
mock.module('@workspace/lib/auth', () => ({ ...realAuth, useAuth: () => ({ user: null }) }));
const realSpace = await import('@workspace/lib/space');
mock.module('@workspace/lib/space', () => ({ ...realSpace, useSpaceSettings: () => ({ data: {} }) }));

const { CardTile } = await import('../../../components/cards/card-tile');
const { CardBody } = await import('../../../components/cards/card-body');
const { colorSurface } = await import('../../../lib/color-surface');

const SURFACE_VARIABLES = ['--surface-bg', '--surface-fg', '--surface-indicator'] as const;

async function surfaceOf(element: React.ReactElement) {
    const { container } = await renderInDocument(element);
    const surface = container.querySelector('[style*="--surface-bg"]');
    if (!(surface instanceof HTMLElement)) throw new Error('no color surface rendered');
    return {
        classes: surface.className.split(' '),
        variables: SURFACE_VARIABLES.map((name) => surface.style.getPropertyValue(name)),
    };
}

test('a tile and an opened card are the same color', async () => {
    const color = eigenColor('orange', 100);
    const tile = await surfaceOf(<CardTile title="A card" color={color} />);
    const body = await surfaceOf(<CardBody title="A card" color={color} />);
    const surface = colorSurface(color, 'panel');
    expect(tile.variables).toEqual(SURFACE_VARIABLES.map((name) => surface.style[name]));
    expect(body.variables).toEqual(tile.variables);
    for (const { classes } of [tile, body]) {
        expect(classes).toEqual(expect.arrayContaining(surface.className.split(' ')));
    }
});
