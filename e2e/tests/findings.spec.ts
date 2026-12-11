import { ADMIN, expect, loginAs, sampleCopy, seed, test } from '../helpers';
import { call, createToken, mcpClient } from '../mcp-helpers';

test.beforeEach(async ({ page }) => {
	await seed(page.request);
	await loginAs(page, ADMIN);
});

test('findings: one card per assessment unit on the engagement’s scale; save draft, approve, reopen; matrix on desktop (#57, #58)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	// Evidence received for (i), and a suspected issue noted.
	await page.goto(`/e/${e.id}/run/events/${e.events[0]!.id}`);
	await page.getByLabel('Status of Access review records for the last two cycles').selectOption('received');
	await expect(page.getByTestId('evidence-Access review records for the last two cycles')).toHaveAttribute(
		'data-status',
		'received'
	);
	const note = page.getByLabel('Note', { exact: true });
	await note.click();
	await note.pressSequentially('/issue');
	await page.keyboard.press('Enter');
	await note.pressSequentially('Three leavers still active @Art. 21(2)(i)');
	await page.keyboard.press('Enter');
	await note.press('Enter');
	await expect(page.getByTestId('note')).toHaveCount(1);

	await page.goto(`/e/${e.id}/findings/matrix`);
	await expect(page.getByTestId('findings-summary')).toHaveText('0 of 8 assessment units concluded.');
	await expect(page.getByRole('table', { name: 'Requirements by scope' })).toBeVisible();
	const card = page.getByTestId('unit-Art. 21(2)(i) @ Head office');
	await expect(card).toContainText('Evidence: 1 of 2 received');
	await expect(card.getByTestId('suspected-issues')).toContainText('Three leavers still active');
	await expect(card.getByLabel('Finding')).toContainText('Minor non-conformity');

	await card.getByLabel('Finding').selectOption({ label: 'Minor non-conformity' });
	await card.getByLabel('Rationale').fill('Three leaver accounts were still active after the leaving date.');
	await card.getByLabel('Access review records for the last two cycles').check();
	await card.getByRole('button', { name: 'Save draft' }).click();
	await expect(card.getByTestId('finding-status')).toHaveText('Draft');
	await card.getByRole('button', { name: 'Approve Art. 21(2)(i)' }).click();
	await expect(card.getByTestId('finding-status')).toHaveText('Conclusion');
	await expect(card).toContainText('Approved by Ada Admin');
	await expect(card.getByRole('button', { name: 'Save draft' })).toHaveCount(0);
	await expect(page.getByTestId('findings-summary')).toHaveText('1 of 8 assessment units concluded.');

	await card.getByRole('button', { name: 'Reopen Art. 21(2)(i)' }).click();
	await expect(card.getByTestId('finding-status')).toHaveText('Draft');
});

test('missing evidence never makes a non-conformity; approve all drafts; conclusions and the findings report (#57, #58, #59)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/findings/matrix`);
	const a = page.getByTestId('unit-Art. 21(2)(a) @ All scopes');
	await a.getByLabel('Finding').selectOption({ label: 'Major non-conformity' });
	await a.getByRole('button', { name: 'Save draft' }).click();
	await expect(a.getByRole('alert')).toContainText('no reasonable assurance');
	await a.getByLabel('Finding').selectOption({ label: 'No reasonable assurance' });
	await a.getByLabel('Rationale').fill('No risk analysis was provided.');
	await a.getByRole('button', { name: 'Save draft' }).click();
	await expect(a.getByTestId('finding-status')).toHaveText('Draft');
	const g = page.getByTestId('unit-Art. 21(2)(g) @ All scopes');
	await g.getByLabel('Finding').selectOption({ label: 'Conformity with positive note' });
	await g.getByLabel('Rationale').fill('Awareness training reaches every new employee in the first week.');
	await g.getByRole('button', { name: 'Save draft' }).click();
	await expect(g.getByTestId('finding-status')).toHaveText('Draft');

	await page
		.getByRole('navigation', { name: 'Findings tabs' })
		.getByRole('link', { name: 'To approve' })
		.click();
	await expect(page.getByRole('list', { name: 'Findings to approve' }).getByRole('article')).toHaveCount(2);
	await page.getByRole('button', { name: 'Approve all drafts' }).click();
	await expect(page.getByRole('status')).toHaveText('2 drafts approved.');

	await page
		.getByRole('navigation', { name: 'Findings tabs' })
		.getByRole('link', { name: 'Conclusions' })
		.click();
	await expect(page.getByRole('list', { name: 'Conclusions' }).getByRole('article')).toHaveCount(2);
	// The report itself is on the Report tab (#249), part by part as it will print.
	await page.getByRole('navigation', { name: 'Findings tabs' }).getByRole('link', { name: 'Report' }).click();
	const preview = page.getByTestId('report-preview');
	await expect(preview.getByRole('heading', { level: 1 })).toHaveText('Audita ziņojums');
	// The ten parts (#165): strengths on page one, the limitation made when Not verified was approved.
	await expect(preview).toContainText('Stiprās puses');
	await expect(preview).toContainText('Awareness training reaches every new employee');
	await expect(preview.getByRole('heading', { name: '4. Ierobežojumi' })).toBeVisible();
	await expect(preview).toContainText('L-1');
	await expect(page.getByTestId('check-verdict')).toContainText('The verdict is not written.');
	await page.getByRole('button', { name: 'Export report as PDF' }).click();
	await expect(page.getByRole('status')).toContainText('.pdf is ready.');
	const download = page.waitForEvent('download');
	await page.getByTestId('download-report').click();
	expect((await download).suggestedFilename()).toMatch(/^findings-report-\d{4}-\d{2}-\d{2}\.pdf$/);

	// One HTML file (#238): opened offline, its overview filters, its codes link inside it.
	await page.getByRole('button', { name: 'Export report as HTML' }).click();
	await expect(page.getByRole('status')).toContainText('.html is ready.');
	const html = page.waitForEvent('download');
	await page.getByTestId('download-report').click();
	const file = await html;
	expect(file.suggestedFilename()).toMatch(/^findings-report-\d{4}-\d{2}-\d{2}\.html$/);
	const saved = test.info().outputPath('report.html');
	await file.saveAs(saved);
	const report = await page.context().newPage();
	// Offline: anything but the file itself is refused.
	await report.route('**/*', (route) =>
		route.request().url().startsWith('file:') ? route.continue() : route.abort()
	);
	await report.goto(`file://${saved}`);
	await expect(report.getByRole('heading', { level: 1 })).toHaveText('Audita ziņojums');
	const rows = report.locator('#req-table tbody tr:visible');
	const all = await rows.count();
	await report.locator('.chip[data-dim="result"]').first().click();
	expect(await rows.count()).toBeLessThan(all);
	await report.getByRole('button', { name: 'Rādīt visu' }).click();
	await expect(rows).toHaveCount(all);
	await report.locator('a[href="#L-1"]').first().click();
	await expect(report.locator('#L-1')).toBeInViewport();
	await report.close();
});

test('Requirements to report: each requirement is fixed on its row, filtered by kind of fix; one is excluded from scope (#194, #201)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/findings/matrix`);
	const a = page.getByTestId('unit-Art. 21(2)(a) @ All scopes');
	await a.getByLabel('Finding').selectOption({ label: 'No reasonable assurance' });
	await a.getByLabel('Rationale').fill('No risk analysis was provided.');
	await a.getByRole('button', { name: 'Save draft' }).click();
	await expect(a.getByTestId('finding-status')).toHaveText('Draft');
	const g = page.getByTestId('unit-Art. 21(2)(g) @ All scopes');
	await g.getByLabel('Finding').selectOption({ label: 'Observation' });
	await g.getByLabel('Rationale').fill('The awareness plan was last updated in 2023.');
	await g.getByRole('button', { name: 'Save draft' }).click();
	await expect(g.getByTestId('finding-status')).toHaveText('Draft');
	await page
		.getByRole('navigation', { name: 'Findings tabs' })
		.getByRole('link', { name: 'To approve' })
		.click();
	await page.getByRole('button', { name: 'Approve all drafts' }).click();
	await expect(page.getByRole('status')).toHaveText('2 drafts approved.');

	await page
		.getByRole('navigation', { name: 'Findings tabs' })
		.getByRole('link', { name: 'Conclusions' })
		.click();
	const list = page.getByTestId('requirements-to-report');
	const rows = list.getByRole('list', { name: 'Requirements to report' }).locator('[data-testid^="rtr-"]');
	const kind = list.getByRole('group', { name: 'Kind of fix' });
	// The observation was approved without a statement: Kind of fix narrows the list to it.
	await kind.getByRole('button', { name: /^No statement · 1$/ }).click();
	await expect(rows).toHaveCount(1);
	const rowG = list.getByTestId('rtr-Art. 21(2)(g)');
	await expect(rowG.getByTestId('report-status')).toHaveText('Observation');
	await expect(rowG).toContainText('No statement');
	await rowG.getByRole('button', { name: 'Write the statement: Art. 21(2)(g)' }).click();
	await rowG.getByLabel(/^Statement of/).fill('The awareness plan dates from 2023 (DOC-01).');
	await rowG.getByRole('button', { name: /^Save statement to / }).click();
	await expect(page.getByRole('status')).toContainText('statement saved');
	// Ready now, so it leaves Needs action; the conclusion stays approved.
	await expect(rows).toHaveCount(0);
	await expect(list).toContainText('No requirement matches these filters.');
	await expect(page.getByRole('list', { name: 'Conclusions' })).toContainText(
		'The awareness plan dates from 2023 (DOC-01).'
	);
	await kind.getByRole('button', { name: /^No statement/ }).click();

	// The scope check, on the Report tab (#249), leads to part 2, where the objective is written.
	const conclusions = page.url();
	await page.goto(conclusions.replace('/findings/conclusions', '/findings/report'));
	const scope = page.getByTestId('check-scope');
	await expect(scope).toContainText('The objective is not written');
	await scope.getByRole('link', { name: 'Fix it' }).click();
	const objective = page.getByTestId('rt-field-objective');
	await objective.getByRole('button', { name: 'Write objective' }).click();
	await objective.getByLabel('Objective').fill('Assess conformity with NIS2 Article 21.');
	await objective.getByRole('button', { name: 'Save objective' }).click();
	await expect(page.getByRole('status')).toHaveText('Objective saved.');
	await expect(scope).toContainText('The exclusions are not written');
	await page.goto(conclusions);

	// Not verified with the limitation approving made: ready, and excluded from scope on its own row.
	await list
		.getByRole('group', { name: 'Show' })
		.getByRole('button', { name: /^Ready/ })
		.click();
	const rowA = list.getByTestId('rtr-Art. 21(2)(a)');
	await expect(rowA.getByTestId('report-status')).toHaveText('No reasonable assurance');
	await rowA.getByRole('button', { name: 'Exclude from scope: Art. 21(2)(a)' }).click();
	await rowA
		.getByLabel(/^Why Art\. 21\(2\)\(a\) is excluded/)
		.fill('Handled by the group IT function, outside this audit.');
	await rowA.getByRole('button', { name: 'Exclude Art. 21(2)(a) from scope' }).click();
	await expect(page.getByRole('status')).toHaveText('Art. 21(2)(a) excluded from the audit scope.');
	await expect(rowA.getByTestId('report-status')).toHaveText('Excluded');
	await expect(rowA).toContainText('Handled by the group IT function');
	await page.goto(conclusions.replace('/findings/conclusions', '/findings/report'));
	await expect(scope).not.toContainText('The exclusions are not written');
	await expect(page.getByTestId('report-preview')).toContainText('Izslēgts no šī audita');
	await expect(page.getByTestId('report-preview')).toContainText(
		'Handled by the group IT function, outside this audit.'
	);
	await page.goto(conclusions);
	await list
		.getByRole('group', { name: 'Show' })
		.getByRole('button', { name: /^Ready/ })
		.click();

	// Reversible.
	await rowA.getByRole('button', { name: 'Bring back into scope: Art. 21(2)(a)' }).click();
	await expect(page.getByRole('status')).toHaveText('Art. 21(2)(a) is back in the audit scope.');
	await expect(rowA.getByTestId('report-status')).toHaveText('No reasonable assurance');
});

test('Requirements to report: select several and exclude them together, closing their open evidence (#201)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/findings/conclusions`);
	const list = page.getByTestId('requirements-to-report');
	const rows = list.getByRole('list', { name: 'Requirements to report' }).locator('[data-testid^="rtr-"]');
	const before = await rows.count();
	expect(before).toBeGreaterThan(2);
	await rows.nth(0).getByRole('checkbox').check();
	await rows.nth(1).getByRole('checkbox').check();
	const bar = page.getByTestId('selection-actions');
	await expect(bar).toContainText('2 selected');
	await expect(bar).toContainText('2 without a finding');
	await bar.getByRole('button', { name: 'Exclude 2 from scope' }).click();
	await bar.getByLabel('Reason, as the report will print it').fill('Not part of the services audited.');
	await bar.getByRole('button', { name: 'Exclude 2 from scope' }).last().click();
	await expect(page.getByRole('status')).toContainText('2 requirements excluded from the audit scope');
	await expect(bar).toHaveCount(0);
	await expect(rows).toHaveCount(before - 2);
	await list
		.getByRole('group', { name: 'Kind of fix' })
		.getByRole('button', { name: /^Excluded/ })
		.click();
	await list.getByRole('group', { name: 'Show' }).getByRole('button', { name: /^All/ }).click();
	await expect(rows).toHaveCount(2);
	await expect(rows.first().getByTestId('report-status')).toHaveText('Excluded');
});

test('a requirement opens as its page from Conclusions; next goes down the list, back returns to it as it was (#212)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/findings/conclusions`);
	const list = page.getByTestId('requirements-to-report');
	await list.getByRole('group', { name: 'Show' }).getByRole('button', { name: /^All/ }).click();
	const rows = list.getByRole('list', { name: 'Requirements to report' }).locator('[data-testid^="rtr-"]');
	expect(await rows.count()).toBeGreaterThan(2);
	const second = rows.nth(1);
	const name = (await second.getAttribute('data-testid'))!.replace(/^rtr-/, '');
	await second.locator('a.au-rtr__name').click();

	const rq = page.getByTestId('requirement-page');
	await expect(rq).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Conclusion and statement' })).toBeVisible();
	await expect(
		rq.getByRole('navigation', { name: /^Clause / }).locator('[aria-current="page"]')
	).toContainText(name);
	await expect(rq.getByRole('navigation', { name: 'Breadcrumb' })).toContainText('All');
	await expect(rq.getByText(/^2 of \d+$/)).toBeVisible();
	await rq.getByTestId('rq-add-evidence').click();
	await expect(rq.getByRole('button', { name: 'Save only' })).toBeVisible();

	// Next goes down the list as Conclusions showed it, and the next requirement opens fresh (#220).
	const addInstructions = rq.getByTestId('rq-redraft').getByRole('button', { name: 'Add instructions' });
	if (await addInstructions.count()) {
		await addInstructions.click();
		await rq.getByLabel('Instructions for this run (optional)').fill('Weigh the interview.');
	}
	await rq.getByTestId('rq-next').click();
	await expect(rq.getByText(/^3 of \d+$/)).toBeVisible();
	await expect(rq.getByLabel('Instructions for this run (optional)')).toHaveCount(0);
	await expect(rq.getByRole('button', { name: 'Save only' })).toHaveCount(0);

	// Back returns to the list as it was, the requirement just done marked.
	await rq.getByTestId('back-to-list').first().click();
	await expect(page).toHaveURL(/conclusions\?just=/);
	await expect(
		list.getByRole('group', { name: 'Show' }).getByRole('button', { name: /^All/ })
	).toHaveAttribute('aria-pressed', 'true');
	await expect(list.locator('.au-rtr__item--just')).toHaveCount(1);
});

test('on the requirement page, its evidence is edited, unlinked and linked again (#214)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/findings/conclusions`);
	const list = page.getByTestId('requirements-to-report');
	await list.getByRole('group', { name: 'Show' }).getByRole('button', { name: /^All/ }).click();
	await list
		.getByRole('group', { name: 'Kind of fix' })
		.getByRole('button', { name: /^Evidence still open/ })
		.click();
	const rows = list.getByRole('list', { name: 'Requirements to report' }).locator('[data-testid^="rtr-"]');
	await rows.first().locator('a.au-rtr__name').click();
	const rq = page.getByTestId('requirement-page');
	const items = rq.locator('[data-testid^="rq-ev-"]');
	await expect(items.first()).toBeVisible();
	const before = await items.count();
	expect(before).toBeGreaterThan(0);
	const first = items.first();
	const code = (await first.getAttribute('data-testid'))!.replace(/^rq-ev-/, '');

	// The evidence item opens as itself.
	await expect(first.getByRole('link', { name: `Open ${code}` })).toHaveAttribute(
		'href',
		/item=evidence_item:/
	);

	// Edit: promised by the CISO.
	// Its actions are icon buttons with their card, as in the Fix it column (#222).
	await expect(first.locator('.au-fix__btn').first()).toBeVisible();
	await first.getByRole('button', { name: /^Edit: / }).click();
	await first.getByLabel('Status').selectOption('promised');
	await first.getByLabel('Promised by').fill('CISO');
	await first.getByRole('button', { name: `Save ${code}` }).click();
	await expect(page.getByRole('status')).toContainText(`${code} saved.`);
	await expect(rq.getByTestId(`rq-ev-${code}`)).toContainText('Promised');

	// Provide it: the add-evidence form opens on the row, this item already ticked as what it answers.
	const row = rq.getByTestId(`rq-ev-${code}`);
	await row.getByRole('button', { name: /^Provide it: / }).click();
	await expect(row.getByRole('checkbox', { name: new RegExp(code) })).toBeChecked();
	await expect(row.getByRole('button', { name: /^Provide it/ })).toHaveAttribute('aria-expanded', 'true');
	await row.getByRole('button', { name: /^Provide it/ }).click();
	await expect(row.getByRole('checkbox', { name: new RegExp(code) })).toHaveCount(0);

	// Will not be provided, with the reason, in one step.
	await row.getByRole('button', { name: /^Will not be provided: / }).click();
	await row.getByLabel(`Why ${code} will not be provided`).fill('The auditee has no such record.');
	await row.getByRole('button', { name: `Close ${code} as will not be provided` }).click();
	await expect(page.getByRole('status')).toContainText(`${code} saved.`);
	await expect(row).toContainText('Will not be provided');

	// Not needed for this requirement: it leaves the list (unlinked, or removed when nothing else uses it).
	await row.getByRole('button', { name: /^Not needed for / }).click();
	await expect(page.getByRole('status')).toContainText(code);
	await expect(items).toHaveCount(before - 1);

	// Link planned evidence back by typing.
	await rq.getByLabel(/^Link planned evidence to /).fill('EV-');
	await rq.getByRole('list', { name: 'Matches' }).getByRole('button').first().click();
	await rq.getByRole('button', { name: /^Link to / }).click();
	await expect(page.getByRole('status')).toContainText('linked.');
	await expect(items).toHaveCount(before);
});

test('on the requirement page, the same fixes as its row: exclude it from scope and bring it back (#225)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/findings/conclusions`);
	const list = page.getByTestId('requirements-to-report');
	await list.getByRole('group', { name: 'Show' }).getByRole('button', { name: /^All/ }).click();
	await list
		.getByRole('group', { name: 'Kind of fix' })
		.getByRole('button', { name: /^No finding/ })
		.click();
	const rows = list.getByRole('list', { name: 'Requirements to report' }).locator('[data-testid^="rtr-"]');
	await rows.first().locator('a.au-rtr__name').click();
	const rq = page.getByTestId('requirement-page');
	const fixes = rq.getByTestId('rq-fixes');
	await expect(fixes.locator('.au-fix__btn').first()).toBeVisible();

	await fixes.getByRole('button', { name: /^Exclude from scope: / }).click();
	const panel = rq.getByTestId('rq-fix-panel');
	await panel.getByLabel(/^Why .* is excluded/).fill('Not used by the auditee.');
	await panel.getByRole('button', { name: /^Exclude .* from scope$/ }).click();
	await expect(page.getByRole('status')).toContainText('excluded from the audit scope');
	await expect(rq.getByText('Excluded from scope: Not used by the auditee.')).toBeVisible();

	await fixes.getByRole('button', { name: /^Bring back into scope: / }).click();
	await expect(page.getByRole('status')).toContainText('back in the audit scope');
	await expect(fixes.getByRole('button', { name: /^Exclude from scope: / })).toBeVisible();
});

test('Requirements to report: one late document for several selected, with when it was received, said in the report (#206)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/findings/conclusions`);
	const list = page.getByTestId('requirements-to-report');
	const rows = list.getByRole('list', { name: 'Requirements to report' }).locator('[data-testid^="rtr-"]');
	await rows.nth(0).getByRole('checkbox').check();
	await rows.nth(1).getByRole('checkbox').check();
	const bar = page.getByTestId('selection-actions');
	await bar.getByRole('button', { name: 'Add evidence for 2' }).click();
	const panel = bar.getByTestId('add-evidence-panel');
	await expect(panel).toContainText('Add evidence for 2 requirements');
	await panel.getByLabel('The document').setInputFiles({
		name: 'hr-pack.txt',
		mimeType: 'text/plain',
		buffer: Buffer.from('Signed appointment letters and training records.')
	});
	await panel.getByLabel('Received on').fill('2026-12-08');
	await panel.getByLabel('At', { exact: true }).fill('17:30');
	await panel
		.getByRole('checkbox', { name: /Say in the report that it was received after fieldwork/ })
		.check();
	await panel.getByRole('button', { name: 'Save only' }).click();
	await expect(panel.getByRole('status')).toContainText('Evidence added: Post-audit review');
	await expect(page.getByTestId('conclusion-figures')).toContainText('in Post-audit review');
	// Part 3 of the report, on the Report tab (#249), names it with the date it was received.
	const reportPage = await page.context().newPage();
	await reportPage.goto(page.url().replace(/\/findings\/conclusions.*$/, '/findings/report'));
	await expect(reportPage.getByTestId('report-preview')).toContainText('2026-12-08');
	await reportPage.close();

	// The same document, already received, is found for another requirement by typing part of its name,
	// and keeps the date it was received.
	await bar.getByRole('button', { name: 'Clear' }).click();
	const third = rows.nth(2);
	await third.getByRole('button', { name: /^Add evidence: / }).click();
	const again = third.getByTestId('add-evidence-panel');
	await again.getByLabel('Or one already received').fill('hr-pack');
	await again.getByRole('button', { name: /hr-pack\.txt/ }).click();
	await expect(again.getByTestId(/-doc-chosen$/)).toContainText('hr-pack.txt');
	await expect(again.getByTestId('received-on')).toContainText('2026');
	await expect(again.getByLabel('Received on')).toHaveCount(0);
	await again.getByRole('button', { name: 'Save only' }).click();
	await expect(again.getByRole('status')).toContainText('Evidence added');
});

test('while deciding a finding, the auditor adds a note and a screenshot as evidence (#179)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/findings/matrix`);
	const card = page.getByTestId('unit-Art. 21(2)(i) @ Head office');
	await card.getByLabel('Finding').selectOption({ label: 'Observation' });
	const add = card.getByTestId('add-evidence-Art. 21(2)(i)');
	await add.getByText('Add evidence').click();
	await add
		.getByLabel('Note', { exact: true })
		.fill('The Head of IT showed the leaver list on screen; 3 accounts open.');
	await add.getByLabel('Files').setInputFiles({
		name: 'leavers-screen.png',
		mimeType: 'image/png',
		buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 8, 9])
	});
	await add.getByRole('group', { name: 'It supports' }).getByRole('checkbox').first().check();
	await add.getByLabel('How well').selectOption('contradicts');
	await add.getByRole('button', { name: 'Add as evidence' }).click();
	await expect(add.getByRole('status')).toContainText(/Added as evidence: SYS-\d\d, SYS-\d\d\./);
	await card.getByText(/^Evidence:/).click();
	await expect(card).toContainText("Auditor's note on Art. 21(2)(i)");
	await expect(card).toContainText('leavers-screen.png: contradicts');
});

test('post-event report from the event screen, without suspected issues (#56)', async ({ page }) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/run/events/${e.events[0]!.id}`);
	await page.getByLabel('Status of Access review records for the last two cycles').selectOption('received');
	await expect(page.getByTestId('evidence-Access review records for the last two cycles')).toHaveAttribute(
		'data-status',
		'received'
	);
	const note = page.getByLabel('Note', { exact: true });
	await note.click();
	await note.pressSequentially('/issue');
	await page.keyboard.press('Enter');
	await note.pressSequentially('auditor only remark');
	await note.press('Enter');
	await expect(page.getByTestId('note')).toHaveCount(1);
	await page.reload();
	await page.getByText('Preview').click();
	const preview = page.getByTestId('report-preview');
	await expect(preview.getByRole('heading', { level: 1 })).toHaveText('Pārskats pēc tikšanās');
	await expect(preview).toContainText('Access review records for the last two cycles');
	await expect(preview).not.toContainText('auditor only remark');
	await page.getByRole('button', { name: 'Export report as DOCX' }).click();
	await expect(page.getByRole('status')).toContainText('.docx is ready.');
});

test('search finds requirements by code or text, events, documents and findings, and opens them as a sheet (#61)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}`);
	const rail = page.getByRole('searchbox', { name: 'Search this engagement' });
	await rail.fill('Art. 21(2)(i)');
	await rail.press('Enter');
	await expect(page).toHaveURL(new RegExp(`/e/${e.id}/search\\?q=`));
	await expect(page.getByRole('region', { name: 'Requirements' })).toContainText('Human resources security');
	await page.getByLabel('Search for').fill('leavers');
	await page.getByRole('button', { name: 'Search' }).click();
	await expect(page.getByRole('region', { name: 'Documents' })).toContainText('Access control policy');
	await page.getByLabel('Search for').fill('backup walkthrough');
	await page.getByRole('button', { name: 'Search' }).click();
	await page
		.getByRole('region', { name: 'Events' })
		.getByRole('link', { name: 'Backup walkthrough' })
		.click();
	await expect(
		page.getByTestId('item-sheet').getByRole('heading', { name: 'Backup walkthrough' })
	).toBeVisible();
});

test('Claude proposes evidence links and findings through MCP; only a person approves (#55, #60)', async ({
	page,
	baseURL
}) => {
	const e = await sampleCopy(page.request);
	const client = await mcpClient(baseURL!, await createToken(page, `Claude ${e.name}`));
	const status = await call(client, 'get_event_status', { engagement_id: e.id, event_id: e.events[0]!.id });
	const leavers = status.evidence.find((x: { text: string }) => x.text.startsWith('Leaver'));
	const transcript = await call(client, 'register_artifact', {
		engagement_id: e.id,
		title: 'Interview transcript',
		kind: 'transcript',
		text: 'The Head of IT showed the leaver list: 41 leavers, 3 accounts still active.'
	});
	await call(client, 'link_evidence', {
		engagement_id: e.id,
		links: [
			{
				artifact_id: transcript.id,
				evidence_item_id: leavers.id,
				locator: 'paragraph 1',
				excerpt: '3 accounts still active',
				sufficiency: 'contradicts'
			}
		]
	});
	const units = await call(client, 'list_assessment_units', { engagement_id: e.id });
	const unit = units.units.find(
		(u: { ref: string; scope: string }) => u.ref === 'nis2:Art. 21(2)(i)' && u.scope === 'Head office'
	);
	const card = await call(client, 'get_assessment_unit', { engagement_id: e.id, unit_id: unit.id });
	expect(card.evidence[0].links[0]).toMatchObject({ status: 'proposed', sufficiency: 'contradicts' });
	await call(client, 'propose_finding', {
		engagement_id: e.id,
		unit_id: unit.id,
		value: 'na',
		rationale: 'Leaver list not yet confirmed.'
	});
	const { tools } = await client.listTools();
	expect(tools.map((t) => t.name).filter((n) => /approve/.test(n))).toEqual([]);
	await client.close();

	await page.goto(`/e/${e.id}/run/events/${e.events[0]!.id}`);
	await expect(page.getByTestId('link-proposals')).toContainText('1 evidence link proposed by AI');
	await page.getByRole('button', { name: 'Accept all' }).click();
	await expect(page.getByTestId('evidence-Leaver list for 2026 with account disable dates')).toHaveAttribute(
		'data-status',
		'received'
	);

	await page.goto(`/e/${e.id}/findings/to-approve`);
	const proposed = page.getByTestId('unit-Art. 21(2)(i) @ Head office');
	await expect(proposed.getByTestId('finding-status')).toHaveText('Proposed by AI');
	await expect(proposed.getByRole('button', { name: /^Approve/ })).toHaveCount(0);
	await proposed.getByRole('button', { name: 'Accept proposal for Art. 21(2)(i)' }).click();
	await expect(proposed.getByTestId('finding-status')).toHaveText('Draft');
});
