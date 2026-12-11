import { ADMIN, AUDITOR, expect, loginAs, sampleCopy, seed, test } from '../helpers';

/** A 1×1 PNG. */
const PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
	'base64'
);

test.beforeEach(async ({ page }) => {
	await seed(page.request);
});

test('an admin sets the report style: logo, fonts and colours, previewed, checked for contrast and used in reports (#239)', async ({
	page
}) => {
	await loginAs(page, AUDITOR);
	expect((await page.goto('/settings/report-style'))!.status()).toBe(403);

	await loginAs(page, ADMIN);
	await page.goto('/settings');
	await page
		.getByRole('navigation', { name: 'Settings' })
		.getByRole('link', { name: 'Report style' })
		.click();
	const form = page.getByTestId('report-style-form');
	const preview = page.getByTestId('report-style-preview');

	// Colours a reader cannot read are flagged as they are picked, and refused on save.
	await form.locator('input[name="tableHeaderBg"]').fill('#222222');
	await form.locator('input[name="tableHeaderText"]').fill('#333333');
	await expect(page.getByTestId('contrast-problems')).toContainText('Table header text on its background');
	await form.getByRole('button', { name: 'Save report style' }).click();
	await expect(page.getByRole('alert')).toContainText('Some colours are hard to read');

	// A readable style, with a logo and serif headings, shows in the preview and saves.
	await form.locator('input[name="tableHeaderText"]').fill('#ffffff');
	await form.locator('input[name="heading"]').fill('#0b3d2e');
	await form.getByLabel('Headings', { exact: true }).selectOption('serif');
	await form
		.getByLabel(/^Upload a logo/)
		.setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG });
	await expect(page.getByTestId('contrast-problems')).toHaveCount(0);
	await expect(preview.locator('img')).toBeVisible();
	await expect(preview).toHaveAttribute('style', /--th-bg: ?#222222/);
	await form.getByRole('button', { name: 'Save report style' }).click();
	await expect(page.getByRole('status').first()).toContainText('Report style saved');
	await page.reload();
	await expect(page.getByText(/Last changed by/)).toBeVisible();
	await expect(page.getByRole('img', { name: 'The logo now' })).toBeVisible();

	// The HTML report carries it.
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/findings/conclusions`);
	await page.getByRole('button', { name: 'Export report as HTML' }).click();
	const file = page.waitForEvent('download');
	await page.getByTestId('download-report').click();
	const saved = test.info().outputPath('styled.html');
	await (await file).saveAs(saved);
	const html = (await import('node:fs')).readFileSync(saved, 'utf8');
	expect(html).toContain('--heading:#0b3d2e');
	expect(html).toContain('--th-bg:#222222');
	expect(html).toMatch(/<img class="logo" src="data:image\/png;base64,/);

	// Reset: back to the app's style, logo gone.
	await page.goto('/settings/report-style');
	await page.getByRole('button', { name: 'Reset to default' }).click();
	await expect(page.getByRole('status').first()).toContainText('Back to the default style');
	await expect(page.getByRole('img', { name: 'The logo now' })).toHaveCount(0);
});
