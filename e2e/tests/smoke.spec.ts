import { ADMIN, expect, PASSWORD, seed, signIn, test } from '../helpers';

test('start, sign in and see the engagements list', async ({ page, request }) => {
	await seed(request);
	await signIn(page, ADMIN, PASSWORD);
	await expect(page).toHaveURL('/');
	await expect(page.getByRole('heading', { name: 'Engagements' })).toBeVisible();
	await expect(page.getByRole('list', { name: 'Engagements' })).toContainText('NIS 2 audit, Riga office');
	// Which build this is, on every screen (#153).
	await expect(page.getByTestId('rail-version')).toHaveText(/^mcp-audit \S+/);
});

test('health is public and reports version and migrations', async ({ request }) => {
	const res = await request.get('/health');
	expect(res.status()).toBe(200);
	const body = await res.json();
	expect(body).toMatchObject({ status: 'ok', database: 'ok', migrations: { pending: 0 } });
	expect(body.version).toBeTruthy();
	expect(body).toHaveProperty('build');
	expect(body).toHaveProperty('built');
});
