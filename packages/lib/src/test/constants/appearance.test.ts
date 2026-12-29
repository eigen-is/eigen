import { expect, test } from 'bun:test';
import { APP_COLOR_VARIABLES } from '../../constants/appearance';
import { adminApp, apps } from '../../core/apps';

test('an accent for every app reaches each app of the registry', () => {
    const colors = [...apps, adminApp].map((app) => app.color).sort();
    expect(APP_COLOR_VARIABLES.map((variable) => `var(${variable})`)).toEqual(colors);
});
