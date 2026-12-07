import { ADMIN, expect, loginAs, sampleCopy, seed, test } from '../helpers';
import { call, createToken, mcpClient } from '../mcp-helpers';

test.beforeEach(async ({ page }) => {
	await seed(page.request);
	await loginAs(page, ADMIN);
});

// A 1×1 PNG; the second file adds a trailing byte so the two are not the same content.
const PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64'
);

test('a proposal about an image shows the image beside the list (#149)', async ({ page, baseURL }) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/setup/documents`);
	await page.getByLabel('Upload documents').setInputFiles([
		{ name: 'SCR-one.png', mimeType: 'image/png', buffer: PNG },
		{ name: 'SCR-two.png', mimeType: 'image/png', buffer: Buffer.concat([PNG, Buffer.from([0])]) },
		{ name: 'log.txt', mimeType: 'text/plain', buffer: Buffer.from('Backups ran daily.') }
	]);
	await page.getByRole('button', { name: 'Upload', exact: true }).click();
	await expect(page.getByText('3 documents added.')).toBeVisible();

	const client = await mcpClient(baseURL!, await createToken(page, 'Image preview'));
	const { artifacts } = (await call(client, 'list_artifacts', { engagement_id: e.id })) as {
		artifacts: { id: string; title: string }[];
	};
	const id = (title: string) => artifacts.find((a) => a.title === title)!.id;
	await call(client, 'recognise_documents', {
		engagement_id: e.id,
		documents: ['SCR-one.png', 'SCR-two.png', 'log.txt'].map((t) => ({
			artifact_id: id(t),
			kind: 'evidence',
			reason: 'A screenshot'
		}))
	});
	await client.close();

	await page.goto(`/e/${e.id}/proposals?type=kind`);
	await expect(page.getByRole('button', { name: 'Show image log.txt' })).toHaveCount(0);
	const preview = page.getByTestId('proposal-preview');
	await expect(preview).toHaveCount(0);

	const one = page.getByRole('button', { name: 'Show image SCR-one.png' });
	await one.click();
	await expect(one).toHaveAttribute('aria-pressed', 'true');
	await expect(preview).toContainText('SCR-one.png');
	await expect(preview.getByRole('img', { name: 'SCR-one.png' })).toHaveAttribute(
		'src',
		`/e/${e.id}/documents/${id('SCR-one.png')}/file`
	);

	await page.getByRole('button', { name: 'Show image SCR-two.png' }).click();
	await expect(one).toHaveAttribute('aria-pressed', 'false');
	await expect(preview.getByRole('img', { name: 'SCR-two.png' })).toBeVisible();

	// Reviewing the previewed proposal takes it, and its image, away.
	await page.getByRole('button', { name: /^Accept SCR-two\.png/ }).click();
	await expect(page.getByText('Proposal accepted.')).toBeVisible();
	await expect(preview).toHaveCount(0);

	await one.click();
	await expect(preview).toBeVisible();
	await preview.getByRole('button', { name: 'Close' }).click();
	await expect(preview).toHaveCount(0);
});
