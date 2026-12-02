import {
	ADMIN,
	AUDITOR,
	addUser,
	expect,
	invite,
	joinLink,
	joinWithPassword,
	loginAs,
	postForm,
	seed,
	test,
	unique
} from '../helpers';

test.beforeEach(async ({ request }) => {
	await seed(request);
});

test('where email is set up, a new user is always invited by email: no one-time password is offered (#116)', async ({
	page,
	browser
}) => {
	const email = `${unique('new')}@example.test`;
	await loginAs(page, ADMIN);
	await page.goto('/settings/users');
	await expect(page.getByRole('button', { name: 'Add user' })).toHaveCount(0);
	// Asked for anyway, the server refuses and says how.
	const refused = await postForm(page, '/settings/users?/create', { name: 'Nora New', email });
	expect(await refused.text()).toContain('invite them by email instead');

	const link = joinLink(await invite(page, '', 'Nora New', email));
	await expect(page.getByTestId('one-time-password')).toHaveCount(0);
	await expect(page.getByTestId(`user-${email}`)).toContainText('Invited');
	const other = await browser.newPage();
	await joinWithPassword(other, link, 'nora-own-password');
	await other.close();
	await page.reload();
	await expect(page.getByTestId(`user-${email}`)).not.toContainText('Invited');
});

test('deactivating a user ends their session; only admins see the Users tab', async ({ page, browser }) => {
	const { email } = await addUser(browser, 'Tim Temp');
	await loginAs(page, ADMIN);
	await page.goto('/settings/users');

	const auditor = await browser.newPage();
	await loginAs(auditor, AUDITOR);
	await auditor.goto('/settings');
	await expect(auditor.getByRole('link', { name: 'Users' })).toHaveCount(0);
	const forbidden = await auditor.goto('/settings/users');
	expect(forbidden?.status()).toBe(403);
	await auditor.close();

	const tim = await browser.newPage();
	await loginAs(tim, email);
	await tim.goto('/settings');
	await expect(tim.getByRole('heading', { name: 'Settings' })).toBeVisible();

	page.on('dialog', (d) => d.accept());
	const card = page.getByTestId(`user-${email}`);
	await card.getByRole('button', { name: 'Deactivate user' }).click();
	await expect(card).toContainText('Deactivated');

	await tim.goto('/settings');
	await expect(tim).toHaveURL(/\/login/);
	await tim.close();
});
