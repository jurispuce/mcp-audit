import { ADMIN, expect, loginAs, seed, test, unique } from '../helpers';
import { call, createToken, mcpClient } from '../mcp-helpers';

test.beforeEach(async ({ page }) => {
	await seed(page.request); // includes the bundled NIS 2 Article 21 source
	await loginAs(page, ADMIN);
});

test('Library, Relationships: overview, mapping that folds to one requirement, and a trace across sources (#266)', async ({
	page,
	baseURL
}) => {
	const code = unique('rel').toLowerCase();
	const client = await mcpClient(baseURL!, await createToken(page, unique('Claude')));
	await call(client, 'upsert_sources', {
		sources: [{ code, title: `Law ${code}`, type: 'law', language: 'en' }]
	});
	await call(client, 'upsert_requirements', {
		source: code,
		requirements: [
			{ ref: '6', title: 'Access control', text: 'Access is limited.' },
			{ ref: '7', title: 'Risk analysis', text: 'Risks are analysed.' }
		]
	});
	await call(client, 'link_requirements', {
		links: [
			{
				from: `${code}:6`,
				to: 'nis2:Art. 21(2)(i)',
				type: 'implements',
				coverage: 'full',
				note: 'Access control'
			},
			{ from: `${code}:7`, to: 'nis2:Art. 21(2)(a)', type: 'details', note: 'Risk analysis' }
		]
	});
	await client.close();

	// Overview: the tab, the sets and how much of NIS 2 has something mapped.
	await page.goto('/library');
	await page.getByRole('link', { name: 'Relationships' }).click();
	await expect(page).toHaveURL(/\/library\/relationships/);
	await expect(page.getByTestId('rel-headline')).toContainText('links across');
	await expect(page.getByTestId(`rel-source-${code}`)).toBeVisible();
	const card = page.getByTestId(`rel-coverage-${code}>nis2`);
	await expect(card).toContainText('0 confirmed · 2 proposed only');

	// Mapping: selecting a requirement folds the view down to it and its link; Show all brings everything back.
	await card.getByRole('button', { name: 'Open mapping' }).click();
	await expect(page).toHaveURL(/view=mapping/);
	const graph = page.getByTestId('mapping-graph');
	await expect(graph.getByTestId('row-Art. 21(2)(b)')).toBeVisible();
	await graph.getByTestId('row-6').click();
	await expect(page.getByTestId('mapping-focus')).toContainText('6: 1 linked requirement');
	await expect(graph.getByTestId('row-Art. 21(2)(b)')).toHaveCSS('opacity', '0');
	await expect(graph.getByTestId('row-Art. 21(2)(i)')).not.toHaveCSS('opacity', '0');
	const details = page.getByTestId('rel-details');
	await expect(details).toContainText('Access control');
	await expect(details).toContainText('implements · full · proposed');
	await page.getByRole('button', { name: 'Show all' }).click();
	await expect(graph.getByTestId('row-Art. 21(2)(b)')).not.toHaveCSS('opacity', '0');

	// Trace: from the law's requirement across every source, then onward by clicking a card.
	await graph.getByTestId('row-6').click();
	await details.getByRole('button', { name: 'Trace across all sources' }).click();
	await expect(page).toHaveURL(/view=trace/);
	const trace = page.getByTestId('trace');
	await expect(trace.getByTestId('trace-6')).toBeVisible();
	await trace.getByTestId('trace-Art. 21(2)(i)').click();
	await expect(details.getByRole('heading', { level: 2 })).toContainText('Art. 21(2)(i)');
	await expect(page.getByRole('navigation', { name: 'Trace path' })).toContainText(`${code} 6`);
	await page.getByRole('button', { name: 'Back' }).click();
	await expect(details.getByRole('heading', { level: 2 })).toContainText('Access control');

	// Search any requirement, in any source.
	await page.getByLabel('Find a requirement to trace').fill('Art. 21(2)(a)');
	await page.getByLabel('Find a requirement to trace').press('Enter');
	await expect(details.getByRole('heading', { level: 2 })).toContainText('Art. 21(2)(a)');
	await expect(trace.getByTestId('trace-7')).toBeVisible();
	// The sets filter what the trace shows.
	await page
		.getByRole('group', { name: 'Sources to include' })
		.getByRole('button', { name: new RegExp(`^${code}`) })
		.click();
	await expect(trace.getByTestId('trace-7')).toHaveCount(0);
});
