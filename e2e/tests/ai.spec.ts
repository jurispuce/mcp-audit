import { makePdf, makeXlsx } from '../../tests/fixtures/make-docs';
import { ADMIN, AUDITOR, expect, loginAs, sampleCopy, seed, test, unique, waitForMail } from '../helpers';
import { call, createToken, mcpClient } from '../mcp-helpers';

/**
 * In-app AI (milestone 7) against the scripted fake gateway (e2e/fake-llm.mjs), which calls the app's
 * real tools. The AI settings are instance-wide, so these run in order.
 */
const LLM_URL = process.env.E2E_LLM_URL ?? 'http://127.0.0.1:4999';

test.describe.configure({ mode: 'serial' });

test.beforeEach(async ({ page }) => {
	await seed(page.request);
	await loginAs(page, ADMIN);
});

async function runAction(page: import('@playwright/test').Page, action: string, label: string) {
	const box = page.getByTestId(`ai-${action}`);
	await box.getByRole('button', { name: label, exact: true }).click();
	await expect(box).toHaveAttribute('data-status', 'succeeded', { timeout: 20_000 });
	return box;
}

test('an admin sets the gateway and models; a model that fails the tool-calling check cannot be assigned (#63)', async ({
	page
}) => {
	// Before set-up, the buttons say why they cannot run.
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/setup/auditee`);
	const derive = page.getByTestId('ai-derive_roles');
	if (await derive.getByText('not set up yet').isVisible()) {
		await expect(derive.getByRole('button', { name: 'Derive roles from documents' })).toBeDisabled();
	}

	await page.goto('/settings/ai');
	await page.getByLabel('Gateway address').fill(LLM_URL);
	await page.getByLabel('Gateway key').fill('sk-test-key');
	await page.getByRole('button', { name: 'Save gateway' }).click();
	await expect(page.getByRole('status')).toHaveText('Gateway saved.');
	await expect(page.getByLabel('Gateway key')).toHaveAttribute('placeholder', /A key is set/);
	await expect(page.locator('body')).not.toContainText('sk-test-key');

	await page.getByRole('button', { name: 'Load models from gateway' }).click();
	await expect(page.getByTestId('gateway-models')).toContainText('fake-tools');

	await page.getByLabel('Model name').fill('fake-notools');
	await page.getByRole('button', { name: 'Add and check model' }).click();
	await expect(page.getByRole('alert')).toContainText('fake-notools failed the tool-calling check');
	await expect(page.getByTestId('model-fake-notools')).toContainText('Failed the check');

	for (const m of ['fake-tools', 'fake-slow', 'fake-broken']) {
		await page.getByLabel('Model name').fill(m);
		await page.getByRole('button', { name: 'Add and check model' }).click();
		await expect(page.getByRole('status')).toHaveText(`${m} passed the tool-calling check.`);
	}
	const def = page.getByLabel('Default for all actions');
	await expect(def.locator('option')).toHaveText(['None', 'fake-broken', 'fake-slow', 'fake-tools']);
	await def.selectOption('fake-tools');
	await page.getByRole('button', { name: 'Save models' }).click();
	await expect(page.getByRole('status')).toHaveText('Models per action saved.');

	// An auditor cannot open AI settings.
	await loginAs(page, AUDITOR);
	const res = await page.goto('/settings/ai');
	expect(res?.status()).toBe(403);
});

test('the five buttons run their skills and produce proposals, reviewed on the screen and on the list (#64-#66)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);

	// Derive roles: proposals on the screen with the bar, then on the review list.
	await page.goto(`/e/${e.id}/setup/auditee`);
	await runAction(page, 'derive_roles', 'Derive roles from documents');
	await expect(page.getByTestId('proposal-bar')).toContainText(
		'1 role proposed from “Derive roles from documents”'
	);
	await expect(page.getByTestId('person-Backup administrator')).toHaveAttribute('data-state', 'proposed');
	await expect(page.getByTestId('rail-proposals')).toContainText('1');
	await page.getByTestId('proposal-bar').getByRole('link', { name: 'Review' }).click();
	await expect(page).toHaveURL(new RegExp(`/e/${e.id}/proposals\\?type=role$`));
	const card = page.getByTestId('proposal-role-Backup administrator: Ilze Kalniņa');
	await expect(card).toContainText('Role · from Derive roles from documents');
	await card.getByRole('button', { name: /^Accept/ }).click();
	await expect(page.getByTestId('no-proposals')).toBeVisible();
	await expect(page.getByTestId('rail-proposals')).toHaveCount(0);
	await expect(page.getByTestId('job-derive_roles')).toContainText('Done');

	// Extract requirements from the documents.
	await page.goto(`/e/${e.id}/setup/documents`);
	await runAction(page, 'extract_internal', 'Extract requirements');
	await expect(page.getByRole('list', { name: 'Proposed internal requirements' })).toContainText(
		'Backups are restored as a test every quarter'
	);

	// Draft plan.
	await page.goto(`/e/${e.id}/plan/events`);
	await runAction(page, 'draft_plan', 'Draft plan');
	await expect(page.getByTestId('drafts-bar')).toContainText('1 drafted event proposed from “Draft plan”');
	await expect(page.getByTestId('event-Backup restore walkthrough')).toHaveAttribute(
		'data-state',
		'proposed'
	);

	// Process event materials.
	await page.goto(`/e/${e.id}/run/events/${e.events[0]!.id}`);
	await runAction(page, 'process_event', 'Process event materials');
	await expect(page.getByTestId('link-proposals')).toContainText('1 evidence link proposed by AI');

	// Propose findings: accepted into drafts, approval stays separate.
	await page.goto(`/e/${e.id}/findings/matrix`);
	await runAction(page, 'propose_findings', 'Propose findings');
	await expect(page.getByTestId('proposal-bar')).toContainText(
		'1 finding proposed from “Propose finding(s)”'
	);

	// Everything waits on the list; accept all of it.
	await page.goto(`/e/${e.id}/proposals`);
	await expect(page.getByRole('list', { name: 'Proposals' }).getByRole('article')).toHaveCount(4);
	await page.getByRole('button', { name: 'Accept all' }).click();
	await expect(page.getByRole('status')).toHaveText('4 proposals accepted.');
	await expect(page.getByTestId('no-proposals')).toBeVisible();

	// What it cost (#157): the fake gateway prices each call at $0.0125.
	const cost = page.getByTestId('rail-ai-cost');
	await expect(cost).toHaveText(/^This audit: \$0\.\d\d of AI$/);
	await expect(cost).not.toHaveText('This audit: $0.00 of AI');
	await cost.click();
	await expect(page).toHaveURL(new RegExp(`/e/${e.id}/ai-cost$`));
	await expect(page.getByTestId('cost-by-model')).toContainText('fake-tools');
	await expect(page.getByTestId('cost-by-action')).toContainText('Derive roles from documents');
	await expect(page.getByTestId('cost-runs')).toContainText('Draft plan');
});

test('Findings: reword a rationale with AI for the value the auditor chose, then accept and approve it, and approve several together (#151, #155)', async ({
	page,
	baseURL
}) => {
	const e = await sampleCopy(page.request);
	const client = await mcpClient(baseURL!, await createToken(page, 'Reword findings'));
	const { units } = (await call(client, 'list_assessment_units', { engagement_id: e.id })) as {
		units: { id: string }[];
	};
	const [a, b, c] = units as [{ id: string }, { id: string }, { id: string }];
	await call(client, 'propose_finding', {
		engagement_id: e.id,
		unit_id: a.id,
		value: 'ofi',
		rationale: 'The review could be automated.'
	});
	for (const u of [b, c])
		await call(client, 'propose_finding', {
			engagement_id: e.id,
			unit_id: u.id,
			value: 'na',
			rationale: 'Not received yet.'
		});
	await client.close();

	await page.goto(`/e/${e.id}/findings/to-approve`);
	const card = page.locator(`[id="unit-${a.id}"]`);
	const why = card.getByLabel('Rationale');
	await expect(why).toHaveValue('The review could be automated.');
	const reword = card.getByTestId('ai-reword');
	await card.getByLabel('Finding', { exact: true }).selectOption({ label: 'Not decided' });
	await reword.getByRole('button', { name: 'Reword with AI' }).click();
	await expect(reword.getByRole('alert')).toHaveText('Choose a finding value first.');

	// The auditor chooses Observation, unsaved, and AI rewrites the rationale for it as a proposal.
	await card.getByLabel('Finding', { exact: true }).selectOption({ label: 'Observation' });
	await reword.getByRole('button', { name: 'Reword with AI' }).click();
	await expect(reword).toHaveAttribute('data-status', 'succeeded', { timeout: 20_000 });
	await expect(card.getByTestId('finding-value')).toHaveText('Observation');
	await expect(card.getByTestId('finding-status')).toHaveText('Proposed by AI');
	await expect(why).toHaveValue(/^Reworded for Observation/);
	await expect(reword).toContainText('Done');

	// Instructions for one run (#237): behind the chevron, sent with that run only.
	const more = reword.getByRole('button', { name: 'Add instructions' });
	await more.click();
	await expect(reword.getByRole('button', { name: 'Hide instructions' })).toHaveAttribute(
		'aria-expanded',
		'true'
	);
	await reword.getByLabel('Instructions for this run (optional)').fill('Say it is not a problem per se.');
	await reword.getByRole('button', { name: 'Reword with AI, with instructions' }).click();
	await expect(reword).toHaveAttribute('data-status', 'succeeded', { timeout: 20_000 });
	await expect(why).toHaveValue(/As asked: Say it is not a problem per se\.$/);
	await expect(reword.getByLabel('Instructions for this run (optional)')).toHaveCount(0);

	// Accept and approve in one step from the menu, with the auditor's edit saved first (#155).
	await why.fill('Reworded and edited by the auditor.');
	await card.getByLabel(/^More ways to accept/).click();
	await card.getByRole('button', { name: /^Accept and approve / }).click();
	await expect(page.getByRole('status')).toHaveText('Approved. The finding is now a conclusion.');
	await expect(card).toHaveCount(0);

	// The rest approved together, AI proposals included (#155).
	const bar = page.getByTestId('selection-bar');
	await page
		.getByRole('checkbox', { name: /^Select / })
		.first()
		.check();
	await bar.getByRole('button', { name: 'Select all 2' }).click();
	await bar.getByRole('button', { name: 'Approve selected' }).click();
	await expect(page.getByText('Nothing waiting for approval.')).toBeVisible();
	await page.goto(`/e/${e.id}/findings/conclusions`);
	const done = page.locator(`[id="unit-${a.id}"]`);
	await expect(done.getByTestId('finding-status')).toHaveText('Conclusion');
	await expect(done).toContainText('Reworded and edited by the auditor.');
});

test('Conclusions: a requirement without a statement opens with its evidence and requirement; AI drafts that one statement, the auditor accepts it (#200, #201)', async ({
	page,
	baseURL
}) => {
	const e = await sampleCopy(page.request);
	const client = await mcpClient(baseURL!, await createToken(page, 'Statements one by one'));
	const { units } = (await call(client, 'list_assessment_units', { engagement_id: e.id })) as {
		units: { id: string }[];
	};
	for (const u of units.slice(0, 2))
		await call(client, 'propose_finding', {
			engagement_id: e.id,
			unit_id: u.id,
			value: 'ofi',
			rationale: 'The review could be automated.'
		});
	await client.close();
	await page.goto(`/e/${e.id}/findings/to-approve`);
	const bar = page.getByTestId('selection-bar');
	await page
		.getByRole('checkbox', { name: /^Select / })
		.first()
		.check();
	await bar.getByRole('button', { name: /^Select all/ }).click();
	await bar.getByRole('button', { name: 'Approve selected' }).click();
	await expect(page.getByText('Nothing waiting for approval.')).toBeVisible();

	await page.goto(`/e/${e.id}/findings/conclusions`);
	const list = page.getByTestId('requirements-to-report');
	await list
		.getByRole('group', { name: 'Kind of fix' })
		.getByRole('button', { name: /^No statement · 2$/ })
		.click();
	const rows = list.getByRole('list', { name: 'Requirements to report' }).locator('[data-testid^="rtr-"]');
	await expect(rows).toHaveCount(2);
	const row = rows.first();
	await row.getByRole('button', { name: /^Write the statement: / }).click();
	// The finding, its evidence and its requirement, each a tab of the row.
	const tabs = row.getByRole('tablist');
	await expect(tabs.getByRole('tab', { name: 'Statement' })).toHaveAttribute('aria-selected', 'true');
	await tabs.getByRole('tab', { name: 'Finding' }).click();
	await expect(row.getByRole('tabpanel')).toContainText('The review could be automated.');
	await tabs.getByRole('tab', { name: /^Evidence/ }).click();
	await expect(row.getByRole('tabpanel')).toBeVisible();
	await tabs.getByRole('tab', { name: 'Requirement' }).press('Home');
	await expect(tabs.getByRole('tab', { name: 'Statement' })).toBeFocused();
	await tabs.getByRole('tab', { name: 'Requirement' }).click();
	await expect(row.getByRole('link', { name: 'Open the requirement' })).toBeVisible();

	// AI drafts this finding's statement only; the auditor edits it and accepts it.
	await tabs.getByRole('tab', { name: 'Statement' }).click();
	const draft = row.locator('[data-testid^="ai-draft-"]');
	await draft.getByRole('button', { name: 'Draft with AI', exact: true }).click();
	await expect(draft).toHaveAttribute('data-status', 'succeeded', { timeout: 20_000 });
	const box = row.getByLabel(/^Statement of/);
	await expect(box).toHaveValue(/the fact found \(DOC-01\)\.$/);
	await expect(row).toContainText('Proposed by AI');
	await expect(rows.nth(1)).not.toContainText('Proposed by AI');
	await box.fill(`${await box.inputValue()} Edited.`);
	await row.getByRole('button', { name: /^Save this statement to / }).click();
	await expect(page.getByRole('status')).toContainText('statement saved');
	await expect(rows).toHaveCount(1);
	await expect(page.getByRole('list', { name: 'Conclusions' })).toContainText('(DOC-01). Edited.');

	// Several selected: AI drafts the statements of those only.
	await rows.first().getByRole('checkbox').check();
	const bulk = page.getByTestId('ai-bulk-statements');
	await bulk.getByRole('button', { name: 'Draft 1 statement with AI', exact: true }).click();
	await expect(bulk).toHaveAttribute('data-status', 'succeeded', { timeout: 20_000 });
	await expect(rows.first()).toContainText('Proposed by AI');
	await list.getByRole('button', { name: 'Accept the proposed statement' }).click();
	await expect(page.getByRole('status')).toHaveText('1 proposed statement accepted.');
	await expect(rows).toHaveCount(0);
});

test('Report tab: each written part drafted or reworked by AI as a proposal beside it, or written from a template (#230, #249)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	// Home says how much is written, and opens the report.
	await page.goto(`/e/${e.id}`);
	await page.getByTestId('report-basis').getByRole('link', { name: 'Open the report' }).click();
	await expect(page).toHaveURL(`/e/${e.id}/findings/report`);

	// Classification on the cover: AI drafts it, the auditor accepts it where it prints.
	const classification = page.getByTestId('rt-field-classification');
	const ai = page.getByTestId('ai-rt-classification');
	await ai.getByRole('button', { name: 'Draft with AI', exact: true }).click();
	await expect(ai).toHaveAttribute('data-status', 'succeeded', { timeout: 20_000 });
	const proposal = page.getByTestId('rt-proposal-classification');
	await expect(proposal).toContainText('CONFIDENTIAL');
	await proposal.getByRole('button', { name: 'Accept the proposal' }).click();
	await expect(proposal).toHaveCount(0);
	await expect(classification).toContainText('CONFIDENTIAL, under the classification scheme');
	await expect(page.getByTestId('part-cover').locator('mark.au-rt-mine').first()).toContainText(
		'CONFIDENTIAL'
	);

	// Distribution from a template, filled from the engagement, saved by the auditor.
	const distribution = page.getByTestId('rt-field-distribution');
	await distribution.getByRole('button', { name: 'Use a template' }).click();
	await expect(distribution.getByLabel('Distribution')).toHaveValue(/Audit team: the lead auditor\./);
	await distribution.getByRole('button', { name: 'Save distribution' }).click();
	await expect(page.getByRole('status')).toHaveText('Distribution saved.');
	await expect(distribution).toContainText('Audit team: the lead auditor.');
	await expect(page.getByTestId('check-control')).not.toContainText('distribution is not written');
	await expect(page.getByTestId('check-control')).not.toContainText('classification is not written');

	// The verdict, with instructions: AI's proposal is edited, then saved; the proposal is settled.
	const verdict = page.getByTestId('ai-rt-verdict');
	await verdict.getByRole('button', { name: 'Add instructions' }).click();
	await verdict.getByLabel('Instructions for this run (optional)').fill('for the board');
	await verdict.getByRole('button', { name: 'Draft with AI, with instructions' }).click();
	await expect(verdict).toHaveAttribute('data-status', 'succeeded', { timeout: 20_000 });
	const drafted = page.getByTestId('rt-proposal-verdict');
	await expect(drafted).toContainText('leavers keep accounts too long. (for the board)');
	await drafted.getByRole('button', { name: 'Edit, then save' }).click();
	const box = page.getByTestId('rt-field-verdict').getByLabel('Verdict');
	await expect(box).toHaveValue(/leavers keep accounts too long/);
	await box.fill('Access is well controlled; leavers keep accounts too long.');
	await page.getByTestId('rt-field-verdict').getByRole('button', { name: 'Save verdict' }).click();
	await expect(page.getByRole('status')).toHaveText('Verdict saved.');
	await expect(page.getByTestId('rt-proposal-verdict')).toHaveCount(0);
	await expect(page.getByTestId('part-p1')).toContainText(
		'Access is well controlled; leavers keep accounts too long.'
	);
	// The conclusion was not asked for: nothing proposed for it.
	await expect(page.getByTestId('rt-proposal-conclusion')).toHaveCount(0);
});

test('an admin asks the operator for more AI budget; auditors see no budget (#158)', async ({ page }) => {
	await page.goto('/settings/ai');
	const section = page.locator('#budget');
	await expect(section.getByRole('heading', { name: 'Request more AI budget' })).toBeVisible();
	// Asked once a day at most: a retry of this test finds the request of the first try.
	if (await section.getByRole('button', { name: 'Request more AI budget' }).isVisible()) {
		await section.getByLabel('Amount (US dollars, optional)').fill('25');
		await section.getByLabel('Note (optional)').fill('Annex A findings next week');
		await section.getByRole('button', { name: 'Request more AI budget' }).click();
		await expect(section.getByRole('status')).toHaveText('Your request was sent to operator@example.test.');
		const mail = await waitForMail(page.request, 'operator@example.test', 'ai_budget_request');
		expect(mail.text).toContain('asks for more AI budget');
		expect(mail.text).toContain('Asked for: $25.00 more.');
		expect(mail.text).toContain('Annex A findings next week');
	}
	await expect(section.getByTestId('budget-request-blocked')).toContainText('Ask again after a day.');
	await expect(section.getByTestId('budget-requests')).toContainText(
		'asked for $25.00: Annex A findings next week'
	);

	await loginAs(page, AUDITOR);
	await page.goto('/');
	await expect(page.getByTestId('rail-ai-budget')).toHaveCount(0);
});

test('a job shows progress and can be cancelled; failures are reported; the engagement model limit applies (#63, #64)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	const limit = async (label: string) => {
		await page.goto(`/e/${e.id}`);
		await page.getByRole('button', { name: 'Edit details' }).click();
		await page.getByLabel('Model for in-app AI').selectOption({ label });
		await page.getByRole('button', { name: 'Save details' }).click();
		await expect(page.getByRole('status')).toHaveText('Engagement details saved.');
	};

	await limit('Only fake-slow');
	await expect(page.getByTestId('engagement-details')).toContainText('limited to fake-slow');
	await page.goto(`/e/${e.id}/plan/events`);
	const box = page.getByTestId('ai-draft_plan');
	await box.getByRole('button', { name: 'Draft plan' }).click();
	await expect(box).toHaveAttribute('data-status', 'running');
	await expect(box.getByRole('listitem').first()).toBeVisible();
	await box.getByRole('button', { name: 'Cancel' }).click();
	await expect(box).toHaveAttribute('data-status', 'cancelled', { timeout: 10_000 });

	await limit('Only fake-broken');
	await page.goto(`/e/${e.id}/plan/events`);
	await box.getByRole('button', { name: 'Draft plan' }).click();
	await expect(box).toHaveAttribute('data-status', 'failed', { timeout: 10_000 });
	await expect(box.getByRole('alert')).toHaveText('The AI gateway answered 500: Upstream model exploded');

	// AI switched off: the buttons are disabled and say why.
	await page.goto(`/e/${e.id}`);
	await page.getByRole('button', { name: 'Edit details' }).click();
	await page.getByLabel('AI may work on this engagement').uncheck();
	await page.getByRole('button', { name: 'Save details' }).click();
	await expect(page.getByRole('status')).toHaveText('Engagement details saved.');
	await page.goto(`/e/${e.id}/findings/matrix`);
	await expect(page.getByRole('button', { name: 'Propose findings' })).toBeDisabled();
	await expect(page.getByTestId('ai-propose_findings')).toContainText(
		'AI is switched off for this engagement'
	);
});

test('library: extract requirements from a document and propose a mapping, landing on review and mapping (#66)', async ({
	page
}) => {
	const code = unique('ailaw')
		.toLowerCase()
		.replace(/[^a-z0-9-]/g, '');
	await page.goto('/library/import');
	await page.getByLabel('Upload a law or standard').setInputFiles({
		name: `${code}.pdf`,
		mimeType: 'application/pdf',
		buffer: Buffer.from(makePdf(['1. Risk management', '2. Backups are tested.']))
	});
	await page.getByRole('button', { name: 'Upload', exact: true }).click();
	await expect(page.getByTestId(`libdoc-${code}.pdf`)).toBeVisible();
	await page.getByLabel('Library document', { exact: true }).selectOption({ label: code });
	await page.getByLabel('Source code for the import').fill(code);
	await runAction(page, 'library_extract', 'Extract requirements');

	await page.goto('/library/review');
	await expect(page.locator('main')).toContainText('Extracted by the test model');

	await page.goto(`/library/mapping?from=${code}&to=nis2`);
	await runAction(page, 'library_mapping', 'Propose mapping');
	await expect(page.getByTestId('mapping-summary')).toContainText('1 proposed link waits');
});

test('library: find the roles, import only the chosen one, and see the role and source text on each tile (#108)', async ({
	page
}) => {
	const code = unique('rolelaw')
		.toLowerCase()
		.replace(/[^a-z0-9-]/g, '');
	await page.goto('/library/import');
	await page.getByLabel('Upload a law or standard').setInputFiles({
		name: `${code}.pdf`,
		mimeType: 'application/pdf',
		buffer: Buffer.from(
			makePdf(['1. Essential entities manage risks.', '2. Important entities test backups.'])
		)
	});
	await page.getByRole('button', { name: 'Upload', exact: true }).click();
	await expect(page.getByTestId(`libdoc-${code}.pdf`)).toBeVisible();
	await page.getByLabel('Library document', { exact: true }).selectOption({ label: code });
	await page.getByLabel('Source code for the import').fill(code);
	await expect(page.getByTestId('import-no-roles')).toContainText('No roles found for this document yet');

	await runAction(page, 'library_roles', 'Find roles');
	const roles = page.getByTestId('import-roles');
	await expect(roles.getByRole('checkbox', { name: 'All roles' })).toBeChecked();
	await expect(roles.getByRole('checkbox', { name: /Essential entity/ })).toBeChecked();
	await roles.getByRole('checkbox', { name: /Important entity/ }).uncheck();
	await expect(roles.getByRole('checkbox', { name: 'All roles' })).not.toBeChecked();
	await runAction(page, 'library_extract', 'Extract requirements');

	await page.goto('/library/review');
	const source = page.locator('article', { hasText: code }).first();
	await expect(source.getByTestId('source-roles')).toContainText(
		'Applies to: Essential entity, Important entity.'
	);
	await source.getByText('Preview and edit the requirements').click();
	const tile = source.getByTestId('proposed-1');
	await expect(tile.getByTestId('applies-to')).toHaveText(/Essential entity/);
	await expect(source.getByTestId('proposed-2')).toHaveCount(0);
	await expect(tile).toContainText('The entity identifies, assesses and treats the risks');
	await tile.getByTestId('source-text').locator('summary').click();
	await expect(tile.getByTestId('source-text')).toContainText(
		'The entity manages the risks referred to in point 3.'
	);

	// The auditor widens it to both roles while reviewing.
	await tile.getByRole('button', { name: 'Edit 1' }).click();
	await tile.getByRole('checkbox', { name: 'Important entity' }).check();
	await tile.getByRole('button', { name: 'Save changes' }).click();
	await expect(page.getByRole('status')).toContainText('1 saved');
	await expect(tile.getByTestId('applies-to')).toContainText('Important entity');
});

test('Find roles again with what to look for keeps the roles the auditor corrected and adds the missing ones (#112)', async ({
	page
}) => {
	const code = unique('hintlaw')
		.toLowerCase()
		.replace(/[^a-z0-9-]/g, '');
	await page.goto('/library/import');
	await page.getByLabel('Upload a law or standard').setInputFiles({
		name: `${code}.pdf`,
		mimeType: 'application/pdf',
		buffer: Buffer.from(makePdf(['1. Entities manage risks.', '5. Suppliers report incidents.']))
	});
	await page.getByRole('button', { name: 'Upload', exact: true }).click();
	await expect(page.getByTestId(`libdoc-${code}.pdf`)).toBeVisible();
	await page.getByLabel('Library document', { exact: true }).selectOption({ label: code });
	await page.getByLabel('Source code for the import').fill(code);
	await runAction(page, 'library_roles', 'Find roles');

	const edit = page.getByTestId('edit-roles');
	await edit.getByText('Correct the roles').click();
	await edit
		.getByTestId('role-essential')
		.getByRole('textbox', { name: 'Role', exact: true })
		.fill('Būtiskais subjekts');
	await edit.getByRole('button', { name: 'Save role Essential entity' }).click();
	await expect(page.getByRole('status')).toHaveText('Role Būtiskais subjekts saved.');

	await page.getByLabel('What to look for (optional)').fill('suppliers');
	await runAction(page, 'library_roles', 'Find roles again');
	const roles = page.getByTestId('import-roles');
	await expect(roles.getByRole('checkbox', { name: /Būtiskais subjekts/ })).toBeVisible();
	await expect(roles.getByRole('checkbox', { name: /Supplier/ })).toBeVisible();
	await expect(roles.getByRole('checkbox', { name: /Essential entity/ })).toHaveCount(0);
});

test('Risks: upload the auditee register, extract its risks with AI, accept them together (#78)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/setup/risks`);
	await page.getByLabel('Upload the auditee’s risk register').setInputFiles({
		name: 'register.xlsx',
		mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
		buffer: Buffer.from(
			await makeXlsx({
				Register: [
					['ID', 'Risk', 'Likelihood', 'Impact', 'Owner'],
					['R-1', 'Ransomware encrypts file servers', 4, 5, 'Head of IT'],
					['R-2', 'Supplier outage stops deliveries', 2, 3, 'COO']
				]
			})
		)
	});
	await page.getByRole('button', { name: 'Upload register' }).click();
	await expect(page.getByRole('status')).toHaveText(
		'register.xlsx added. Extract its risks with AI, or add them by hand.'
	);
	await expect(page.getByTestId('register-register.xlsx')).toContainText('Text read');

	await runAction(page, 'extract_risks', 'Extract risks');
	await expect(page.getByTestId('proposal-bar')).toContainText('2 risks proposed from “Extract risks”');
	const proposedList = page.getByRole('list', { name: 'Proposed risks' });
	await expect(proposedList.getByTestId('risk-Ransomware encrypts file servers')).toContainText(
		'Auditee register · High'
	);
	await expect(proposedList).toContainText('R-2, likelihood 2 × impact 3');

	await page.getByTestId('selection-bar').getByRole('button', { name: 'Select all 2' }).click();
	await page.getByTestId('selection-bar').getByRole('button', { name: 'Accept selected' }).click();
	// With nothing left to review, the proposed section and its bar go away.
	await expect(proposedList).toHaveCount(0);
	await expect(page.getByTestId('risk-Ransomware encrypts file servers')).toContainText('High');
	await expect(page.getByRole('list', { name: 'Risks', exact: true })).toContainText(
		'Supplier outage stops deliveries'
	);
});

test('Recognise documents: kinds proposed and confirmed; the register, rules and sites found are offered on later screens (#115)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/setup/documents`);
	await page.getByLabel('Upload documents').setInputFiles([
		{
			name: 'Riska_registrs_2026.csv',
			mimeType: 'text/csv',
			buffer: Buffer.from('ID;Risk;Level\nR-1;Leavers;High')
		},
		{
			name: 'incidents-2026.csv',
			mimeType: 'text/csv',
			buffer: Buffer.from('Date;Incident\n2026-03-02;Phishing')
		},
		{
			name: 'security-policy.txt',
			mimeType: 'text/plain',
			buffer: Buffer.from('We follow ISO/IEC 27001. The Riga data centre hosts the servers.')
		}
	]);
	await page.getByRole('button', { name: 'Upload', exact: true }).click();
	await expect(page.getByTestId('path-bar')).toHaveAttribute('data-substep', 'documents');
	await expect(page.getByTestId('kinds-summary')).toContainText('4 without a kind.');

	await runAction(page, 'recognise_documents', 'Recognise documents');
	await expect(page.getByTestId('kinds-summary')).toContainText('4 recognised, to confirm.');
	await expect(page.getByTestId('document-Riska_registrs_2026.csv')).toContainText(
		'Recognised: Risk register'
	);
	const found = page.getByTestId('found-in-documents');
	await expect(found.getByTestId('found-risk_register')).toContainText('(recognised; confirm its kind)');
	await expect(found.getByTestId('found-incident_register')).toContainText('incidents-2026.csv');
	await expect(found.getByTestId('found-references-missing')).toContainText('ISO/IEC 27001');
	await expect(found.getByTestId('found-sites')).toContainText('Riga data centre');

	// The kinds wait on Proposals too; one is set by hand instead, the rest confirmed together.
	await page.goto(`/e/${e.id}/proposals`);
	await expect(page.getByRole('link', { name: /^Document kinds/ })).toBeVisible();
	await expect(page.getByRole('main')).toContainText('Riska_registrs_2026.csv: Risk register');
	await page.goto(`/e/${e.id}/setup/documents`);
	await page.getByRole('button', { name: 'Reject the recognised kind of security-policy.txt' }).click();
	await expect(page.getByRole('status')).toHaveText('Recognised kind rejected. Set the kind with Edit.');
	await page.getByTestId('confirm-all-kinds').click();
	await expect(page.getByRole('status')).toHaveText('3 kinds confirmed.');
	await page.getByRole('button', { name: 'Edit security-policy.txt' }).click();
	await page.getByLabel('Kind').selectOption('policy');
	await page.getByRole('button', { name: 'Save document' }).click();
	await expect(page.getByTestId('kinds-summary')).toHaveText('Every document has a kind.');

	// Risks offers the register already uploaded; another one is still possible.
	await page.goto(`/e/${e.id}/setup/risks`);
	await expect(page.getByTestId('register-from-documents')).toBeVisible();
	await expect(page.getByTestId('register-Riska_registrs_2026.csv')).toBeVisible();
	await expect(page.getByTestId('other-register')).not.toHaveAttribute('open', '');

	// Requirements names the rule the library lacks; Scopes offers the site as a scope.
	await page.goto(`/e/${e.id}/setup/requirements`);
	await expect(page.getByTestId('document-references')).toContainText('ISO/IEC 27001 is not in the library.');
	await page.goto(`/e/${e.id}/setup/scopes`);
	await page
		.getByTestId('document-sites')
		.getByRole('button', { name: 'Add Riga data centre as a scope' })
		.click();
	await expect(page.getByTestId('scope-Riga data centre')).toBeVisible();
	await expect(page.getByTestId('document-sites')).toHaveCount(0);

	// Home: the documents substep is done.
	await page.goto(`/e/${e.id}`);
	await expect(page.getByTestId('substep-documents')).toHaveAttribute('data-state', 'done');
	await expect(page.getByTestId('substep-documents')).toContainText('risk register, incident register found');
});

test('Describe images: screenshots get a description to read and link; a person can correct it (#119)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/setup/documents`);
	await page.getByLabel('Upload documents').setInputFiles({
		name: 'SCR-20261201-ozcy.png',
		mimeType: 'image/png',
		buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
	});
	await page.getByRole('button', { name: 'Upload', exact: true }).click();
	const box = await runAction(page, 'describe_images', 'Describe images');
	await expect(box).toContainText('1 of 1 image described');
	const image = page.getByTestId('image-SCR-20261201-ozcy.png');
	await expect(image.getByTestId('image-description')).toContainText(
		'Written by AI: check it against the image.'
	);
	await expect(image.getByTestId('image-description')).toContainText('Findings: 2 high, 5 medium, 11 low.');

	await image.getByText('Correct the description').click();
	await image
		.getByLabel('What the image shows')
		.fill('Nessus report of 2026-11-28: 2 high findings, both on the VPN gateway.');
	await image.getByRole('button', { name: 'Save description' }).click();
	await expect(page.getByRole('status')).toHaveText('Description of SCR-20261201-ozcy.png saved.');
	await expect(image.getByTestId('image-description')).toContainText('both on the VPN gateway');
	await expect(image.getByTestId('image-description')).not.toContainText('Written by AI');
});

test('Run, Inbox: an image shows what it shows, and Process with AI proposes its links (#160)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/setup/documents`);
	await page.getByLabel('Upload documents').setInputFiles({
		name: 'SCR-inbox.png',
		mimeType: 'image/png',
		buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 4, 5, 6])
	});
	await page.getByRole('button', { name: 'Upload', exact: true }).click();
	await runAction(page, 'describe_images', 'Describe images');

	await page.goto(`/e/${e.id}/run/inbox`);
	const item = page.getByTestId('inbox-SCR-inbox.png');
	const described = item.getByTestId('inbox-description');
	await described.getByText('What the image shows').click();
	await expect(described).toContainText('Findings: 2 high, 5 medium, 11 low.');

	// The details panel shows the image and its description.
	await item.getByRole('link', { name: 'SCR-inbox.png' }).click();
	await expect(page.getByTestId('artifact-description')).toContainText('Findings: 2 high');
	await expect(page.getByRole('dialog').getByRole('img', { name: 'SCR-inbox.png' })).toHaveCount(1);
	await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();

	const ai = item.getByTestId('ai-process-SCR-inbox.png');
	await ai.getByRole('button', { name: 'Process with AI' }).click();
	await expect(ai).toHaveAttribute('data-status', 'succeeded', { timeout: 20_000 });
	await page.goto(`/e/${e.id}/proposals?type=link`);
	await expect(page.getByRole('list', { name: 'Proposals' })).toContainText('SCR-inbox.png →');
});

test('Process uploaded files: a procedure at an event gives internal requirements, follow-up evidence and a link (#139)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/run/events/${e.events[0]!.id}`);
	await page.locator('input[name="files"]:not([capture])').setInputFiles({
		name: 'leaver-procedure.txt',
		mimeType: 'text/plain',
		buffer: Buffer.from('2 Leavers are disabled on their last day.')
	});
	await expect(page.getByRole('status')).toContainText('1 file added');
	await page.getByLabel('Plan follow-up evidence at').selectOption({ index: 1 });
	await runAction(page, 'process_files', 'Process uploaded files');
	await expect(page.getByTestId('link-proposals')).toContainText('1 evidence link proposed by AI');
	await page.goto(`/e/${e.id}/proposals`);
	await expect(page.getByText('Leavers are disabled on their last day')).toBeVisible();
	await expect(page.getByText('Leaver list showing last day and disable date')).toBeVisible();
});

test('ISO 27001: upload the SoA, check the scope against it with AI, keep or remove each conflict (#81)', async ({
	page,
	baseURL
}) => {
	const code = unique('iso27001');
	const refs = ['A.5.1', 'A.5.2', 'A.7.1', 'A.7.2', 'A.8.1'];
	await page.goto('/library/import');
	await page
		.getByLabel('Or paste the YAML')
		.fill(
			`id: ${code}\ntitle: ISO/IEC 27001 test ${code}\ntype: standard\nlanguage: en\nrequirements:\n${refs.map((r) => `  - {id: "${r}", title: Control ${r}}`).join('\n')}\n`
		);
	await page.getByRole('button', { name: 'Import source' }).click();
	await expect(page.getByTestId('import-report')).toBeVisible();

	const e = await sampleCopy(page.request);
	const client = await mcpClient(baseURL!, await createToken(page, 'SoA test'));
	await call(client, 'select_requirements', {
		engagement_id: e.id,
		select: ['A.5.1', 'A.5.2', 'A.7.1', 'A.7.2'].map((r) => `${code}:${r}`)
	});
	await client.close();

	await page.goto(`/e/${e.id}/setup/requirements`);
	const panel = page.getByTestId('soa-panel');
	await expect(panel).toContainText('Upload the auditee');
	await panel.getByLabel('Statement of Applicability').setInputFiles({
		name: 'soa.md',
		mimeType: 'text/markdown',
		buffer: Buffer.from(
			'Control | Title | Applicable | Justification\nA.5.1 | Policies | Yes | Required\nA.5.2 | Roles | Yes | Required\nA.7.1 | Perimeters | No | Fully remote company, no offices\nA.8.1 | Devices | Yes | Laptops\n'
		)
	});
	await panel.getByRole('button', { name: 'Upload SoA' }).click();
	await expect(page.getByRole('status')).toHaveText('soa.md added. Check the scope against it with AI.');

	await runAction(page, 'check_soa', 'Check scope against SoA');
	await expect(panel).toContainText('2 conflicts to decide.');
	await expect(panel.getByTestId('soa-A.7.1')).toContainText('Excluded in the SoA');
	await expect(panel.getByTestId('soa-A.7.1')).toContainText('“Fully remote company, no offices”');
	await expect(panel.getByTestId('soa-A.7.2')).toContainText('Not listed in the SoA');
	await expect(panel.getByTestId('soa-not-in-scope')).toContainText(
		'1 control applicable in the SoA but not in the audit scope'
	);

	await panel.getByLabel('Why keep A.7.1 in scope').fill('Test the exclusion: staff use a co-working space.');
	await panel.getByTestId('soa-A.7.1').getByRole('button', { name: 'Keep in scope' }).click();
	await expect(panel.getByTestId('soa-A.7.1')).toContainText('Kept in scope');
	await expect(panel.getByTestId('soa-A.7.1')).toContainText(
		'Kept: Test the exclusion: staff use a co-working space.'
	);

	page.once('dialog', (d) => d.accept());
	await panel.getByRole('button', { name: 'Remove A.7.2 from scope' }).click();
	await expect(page.getByRole('status')).toHaveText(
		'Removed from the audit scope. It can be selected again below.'
	);
	await expect(panel).toContainText('Every conflict with the SoA is decided.');
	await expect(panel.getByTestId('soa-A.7.2')).toHaveCount(0);
});

test('Recheck against new version proposes an update or a removal; the auditor accepts or rejects each (#76)', async ({
	page,
	baseURL
}) => {
	const e = await sampleCopy(page.request);
	const file = (name: string, text: string) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
	await page.goto(`/e/${e.id}/setup/documents`);
	await page
		.getByLabel('Upload documents')
		.setInputFiles(
			file('mfa-v1.txt', '1 Access\n1.1 MFA\nAdmins use MFA.\n1.2 Tokens\nHardware tokens are issued.\n')
		);
	await page.getByRole('button', { name: 'Upload', exact: true }).click();
	await expect(page.getByText('1 document added.')).toBeVisible();
	const client = await mcpClient(baseURL!, await createToken(page, 'Recheck rules'));
	const { artifacts } = (await call(client, 'list_artifacts', { engagement_id: e.id })) as {
		artifacts: { id: string; title: string }[];
	};
	const v1 = artifacts.find((a) => a.title === 'mfa-v1.txt')!;
	await call(client, 'upsert_internal_requirements', {
		engagement_id: e.id,
		artifact_id: v1.id,
		requirements: [
			{ title: 'Admins use MFA', quote: 'Admins use MFA.', section: '1.1' },
			{ title: 'Hardware tokens', quote: 'Hardware tokens are issued.', section: '1.2' }
		]
	});
	await client.close();
	await page.goto(`/e/${e.id}/setup/documents`);
	await page.getByRole('button', { name: 'Accept all' }).first().click();
	await expect(page.getByText('2 proposed internal requirements accepted.')).toBeVisible();

	await page.getByRole('button', { name: 'Upload new version of mfa-v1.txt' }).click();
	await page
		.getByLabel('New version of mfa-v1.txt')
		.setInputFiles(file('mfa-v2.txt', '2 Access\n2.1 MFA\nAll users and admins use MFA for every system.\n'));
	await page.getByRole('button', { name: 'Upload new version', exact: true }).click();
	await expect(page.getByTestId('review-banner')).toContainText(
		'2 internal requirements need review after a new version of mfa-v1.txt.'
	);

	await runAction(page, 'recheck_internal', 'Recheck against new version');
	await page.reload();
	await expect(page.getByTestId('review-banner')).toContainText('2 proposals wait for you');
	const proposals = page.getByRole('list', { name: 'Proposals after a new version' });
	await expect(proposals.getByRole('article')).toHaveCount(2);
	const mfa = proposals.getByRole('article').filter({ hasText: 'Admins use MFA' });
	// The scripted model proposes the closest passage as the new quote; the section follows it.
	await expect(mfa.getByTestId('recheck-proposal')).toContainText(
		'“Admins use MFA.” → “admins use MFA” § 1.1 → 2.1'
	);
	await expect(mfa.getByTestId('recheck-proposal')).toContainText(
		'Why: Reworded in the new version, section 2.1.'
	);
	const ref = (await mfa.locator('.au-ref').first().textContent())!.split(' ')[0]!;
	await mfa.getByRole('button', { name: `Accept the proposal for ${ref}` }).click();
	await expect(page.getByText('Update accepted.')).toBeVisible();
	await expect(page.getByRole('list', { name: 'Internal requirements', exact: true })).toContainText(
		'mfa-v2.txt § 2.1'
	);

	const tokens = proposals.getByRole('article').filter({ hasText: 'Hardware tokens' });
	const ref2 = (await tokens.locator('.au-ref').first().textContent())!.split(' ')[0]!;
	await tokens.getByRole('button', { name: `Reject the proposal for ${ref2}` }).click();
	await expect(page.getByText('Proposal rejected; the requirement still needs review.')).toBeVisible();
	await expect(
		page.getByRole('list', { name: 'Internal requirements to review' }).getByRole('article')
	).toContainText(['Hardware tokens']);
	await expect(page.getByTestId('review-banner')).toContainText('1 internal requirement needs review');
});

test('a key with a budget: Settings, AI shows what is left; a used-up budget and a switched-off key are said in words (#95)', async ({
	page
}) => {
	// The gateway's key management, as the person who runs it would use it (the tenant command does).
	const GATEWAY = 'http://127.0.0.1:4999';
	const admin = { authorization: 'Bearer sk-master' };
	const made = await page.request.post(`${GATEWAY}/key/generate`, {
		headers: admin,
		data: { key_alias: 'e2e-tenant', max_budget: 0.25, budget_duration: '30d', models: ['fake-tools'] }
	});
	const key = ((await made.json()) as { key: string }).key;
	const setKey = async (value: string) => {
		await page.goto('/settings/ai');
		await page.getByLabel('Gateway key').fill(value);
		await page.getByRole('button', { name: 'Save gateway' }).click();
		await expect(page.getByRole('status')).toHaveText('Gateway saved.');
	};
	const budget = page.getByTestId('ai-budget');
	const e = await sampleCopy(page.request);
	const derive = async () => {
		await page.goto(`/e/${e.id}/setup/auditee`);
		const box = page.getByTestId('ai-derive_roles');
		await box.getByRole('button', { name: 'Derive roles from documents', exact: true }).click();
		await expect(box).toHaveAttribute('data-status', 'failed', { timeout: 20_000 });
		return box.getByRole('alert');
	};

	try {
		// A key without a budget shows no figures.
		await page.goto('/settings/ai');
		await expect(budget).toHaveCount(0);

		await setKey(key);
		await expect(budget).toContainText('$0.00 of $0.25 used');
		await expect(budget).toContainText('$0.25 left.');
		await expect(budget).toContainText('Starts again on');
		await expect(page.locator('body')).not.toContainText(key);

		// The budget runs out in the middle of an action: the button says so, in words.
		await expect(await derive()).toHaveText(
			'The AI budget of this instance is used up for now. An admin can see on Settings, AI when it resets; the person who runs the instance can raise it.'
		);
		await page.goto('/settings/ai');
		await expect(budget).toContainText('$0.25 of $0.25 used: the budget is used up');
		await expect(budget).toContainText('$0.00 left.');

		// The person who runs the gateway raises it: the instance works again, with nothing to do here.
		await page.request.post(`${GATEWAY}/key/update`, { headers: admin, data: { key, max_budget: 5 } });
		await page.goto(`/e/${e.id}/setup/auditee`);
		await runAction(page, 'derive_roles', 'Derive roles from documents');

		// Switched off at the gateway: the button says so and nothing is written, not even in part.
		await page.request.post(`${GATEWAY}/key/block`, { headers: admin, data: { key } });
		const other = await sampleCopy(page.request);
		await page.goto(`/e/${other.id}/setup/auditee`);
		const box = page.getByTestId('ai-derive_roles');
		await box.getByRole('button', { name: 'Derive roles from documents', exact: true }).click();
		await expect(box).toHaveAttribute('data-status', 'failed', { timeout: 20_000 });
		await expect(box.getByRole('alert')).toHaveText(
			'AI is switched off for this instance by the person who runs it. Everything else works as usual.'
		);
		await page.reload();
		await expect(page.getByTestId('proposal-bar')).toHaveCount(0);
		await expect(page.getByTestId('person-Backup administrator')).toHaveCount(0);
		await page.goto('/settings/ai');
		await expect(budget).toContainText('AI is switched off for this instance');

		// Everything else works, and a person's own Claude through MCP does not go through the gateway.
		const token = await createToken(page, unique('budget'));
		const client = await mcpClient(new URL(page.url()).origin, token);
		const listed = await call(client, 'list_engagements', {});
		expect(JSON.stringify(listed)).toContain(other.id);
		await client.close();
	} finally {
		// The settings are instance-wide: put the key of the other tests back.
		await setKey('sk-test-key');
	}
	await expect(budget).toHaveCount(0);
});

test('Conclusions: evidence after fieldwork on the row, a note on the Post-audit review; AI redrafts the approved finding and the auditor accepts it (#206)', async ({
	page,
	baseURL
}) => {
	const e = await sampleCopy(page.request);
	const client = await mcpClient(baseURL!, await createToken(page, 'Redraft after fieldwork'));
	const { units } = (await call(client, 'list_assessment_units', { engagement_id: e.id })) as {
		units: { id: string }[];
	};
	for (const u of units.slice(0, 2))
		await call(client, 'propose_finding', {
			engagement_id: e.id,
			unit_id: u.id,
			value: 'na',
			rationale: 'No appointment records were received.'
		});
	await client.close();
	await page.goto(`/e/${e.id}/findings/to-approve`);
	await page
		.getByRole('checkbox', { name: /^Select / })
		.first()
		.check();
	const bar = page.getByTestId('selection-bar');
	await bar.getByRole('button', { name: /^Select all/ }).click();
	await bar.getByRole('button', { name: 'Approve selected' }).click();
	await expect(page.getByText('Nothing waiting for approval.')).toBeVisible();

	// Findings opens on Conclusions, with its figures.
	await page.goto(`/e/${e.id}/findings`);
	await expect(page).toHaveURL(`/e/${e.id}/findings/conclusions`);
	await expect(page.getByTestId('conclusion-figures')).toContainText('No reasonable assurance');
	const list = page.getByTestId('requirements-to-report');
	await list.getByRole('group', { name: 'Show' }).getByRole('button', { name: /^All/ }).click();
	const first = list
		.getByRole('list', { name: 'Requirements to report' })
		.locator('[data-testid^="rtr-"]')
		.filter({ has: page.getByTestId('report-status').filter({ hasText: 'No reasonable assurance' }) })
		.first();
	const rowId = (await first.getAttribute('data-testid'))!;
	const row = list.getByTestId(rowId);
	await row.getByRole('button', { name: /^Add evidence: / }).click();
	const panel = row.getByTestId('add-evidence-panel');
	await panel.getByRole('tab', { name: 'What I saw or was told' }).click();
	await panel.getByLabel('Note').fill('Checked the intranet page: it lists the five ISMS role holders.');
	await panel.getByRole('radio', { name: 'Observation: I saw it' }).check();
	await expect(panel.getByRole('radio', { name: /After fieldwork/ })).toBeChecked();
	await panel.getByRole('button', { name: 'Save and redraft with AI' }).click();
	await expect(panel.getByRole('status')).toContainText('Evidence added');
	// The AI button follows the redraft the save started, rather than offering a second run that is refused
	// (the test model can finish before the button looks, so its status is not checked); the form starts
	// again with its defaults chosen.
	await expect(panel.getByTestId('ai-redraft')).not.toContainText('already running');
	await expect(panel.getByRole('radio', { name: /After fieldwork/ })).toBeChecked();
	await expect(panel.getByLabel('Note')).toHaveValue('');

	// The redraft waits beside the approved finding; the auditor compares and accepts it.
	await expect(async () => {
		await page.reload();
		await expect(list).toContainText('Redraft proposed by AI: Conformity', { timeout: 1000 });
	}).toPass({ timeout: 20_000 });
	await list
		.getByRole('group', { name: 'Kind of fix' })
		.getByRole('button', { name: /^Redraft to review · 1$/ })
		.click();
	await row.getByRole('button', { name: /^Review the redraft: / }).click();
	const table = row.getByRole('table', { name: 'Approved and proposed' });
	await expect(table).toContainText('No reasonable assurance');
	await expect(table).toContainText('Redrafted: the evidence added after fieldwork');
	// The auditor concludes otherwise: AI rewords the redraft for the value they chose (#218).
	await expect(row.getByTestId('rd-reword')).toHaveCount(0);
	await row.getByLabel('Your conclusion').selectOption({ label: 'Observation' });
	await row.getByTestId('rd-reword').getByRole('button', { name: 'Reword with AI for Observation' }).click();
	await expect(async () => {
		await page.reload();
		await expect(list).toContainText('Redraft proposed by AI: Observation', { timeout: 1000 });
	}).toPass({ timeout: 20_000 });
	await list
		.getByRole('group', { name: 'Kind of fix' })
		.getByRole('button', { name: /^Redraft to review · 1$/ })
		.click();
	await row.getByRole('button', { name: /^Review the redraft: / }).click();
	await expect(row.getByLabel('Your conclusion')).toHaveValue(/.+/);
	await expect(row.getByTestId('rd-reword')).toHaveCount(0);
	await expect(row.getByLabel('Rationale')).toHaveValue(/^Reworded for Observation/);
	await row
		.getByLabel('Statement for the report')
		.fill('The intranet page lists the roles, but it is from 2024 (DOC-01).');
	await row.getByTestId('accept-redraft').click();
	await expect(page.getByRole('status').first()).toContainText('approved as you concluded it');
	await list.getByRole('group', { name: 'Show' }).getByRole('button', { name: /^All/ }).click();
	await list
		.getByRole('group', { name: 'Kind of fix' })
		.getByRole('button', { name: /^Redraft to review/ })
		.click();
	await expect(list.getByTestId(rowId).getByTestId('report-status')).toHaveText('Observation');

	// The note sits on the Post-audit review, which is no part of the plan.
	await page.goto(`/e/${e.id}/run/events`);
	await page.getByRole('link', { name: /Post-audit review/ }).click();
	await expect(page.locator('main')).toContainText('Checked the intranet page');
	await page.goto(`/e/${e.id}/plan/events`);
	await expect(page.locator('main')).not.toContainText('Post-audit review');
});

test('Conclusions: statements that give advice open filtered from the check; moved by hand or by AI (#236)', async ({
	page,
	baseURL
}) => {
	const e = await sampleCopy(page.request);
	const client = await mcpClient(baseURL!, await createToken(page, 'Advice apart'));
	const { units } = (await call(client, 'list_assessment_units', { engagement_id: e.id })) as {
		units: { id: string }[];
	};
	for (const u of units.slice(0, 2))
		await call(client, 'propose_finding', {
			engagement_id: e.id,
			unit_id: u.id,
			value: 'ofi',
			rationale: 'The review is manual.',
			statement: 'The review is done by hand (DOC-01). It should be automated.'
		});
	await client.close();
	await page.goto(`/e/${e.id}/findings/to-approve`);
	const bar = page.getByTestId('selection-bar');
	await page
		.getByRole('checkbox', { name: /^Select / })
		.first()
		.check();
	await bar.getByRole('button', { name: /^Select all/ }).click();
	await bar.getByRole('button', { name: 'Approve selected' }).click();
	await expect(page.getByText('Nothing waiting for approval.')).toBeVisible();

	// The check, on the Report tab (#249), links to the list, filtered to those two.
	await page.goto(`/e/${e.id}/findings/report`);
	await expect(page.getByTestId('check-gaps-advice')).toContainText('2 statements give advice');
	await page.getByTestId('check-fix-advice').click();
	const list = page.getByTestId('requirements-to-report');
	await expect(
		list.getByRole('group', { name: 'Kind of fix' }).getByRole('button', { name: /^Gives advice · 2$/ })
	).toHaveAttribute('aria-pressed', 'true');
	const rows = list.getByRole('list', { name: 'Requirements to report' }).locator('[data-testid^="rtr-"]');
	await expect(rows).toHaveCount(2);

	// By hand: the advice is marked and already moved; the auditor checks both and saves.
	const row = rows.first();
	await row.getByRole('button', { name: /^Move the advice: / }).click();
	await expect(row.getByTestId('advice-now').locator('mark')).toHaveText('It should be automated.');
	await expect(row.getByLabel(/^Statement of/)).toHaveValue('The review is done by hand (DOC-01).');
	await expect(row.getByLabel(/^Recommendation of/)).toHaveValue('It should be automated.');
	await row.getByRole('button', { name: /^Save both to / }).click();
	await expect(page.getByRole('status')).toContainText('advice moved to the recommendation');
	await expect(rows).toHaveCount(1);

	// With AI: it proposes both; the auditor saves them.
	const other = rows.first();
	await other.getByRole('button', { name: /^Separate it with AI: / }).click();
	const ai = other.locator('[data-testid^="ai-draft-"]');
	await ai.getByRole('button', { name: 'Separate it with AI', exact: true }).click();
	await expect(ai).toHaveAttribute('data-status', 'succeeded', { timeout: 20_000 });
	await expect(other.getByLabel(/^Statement of/)).toHaveValue(/the fact found \(DOC-01\)\.$/);
	await expect(other.getByLabel(/^Recommendation of/)).toHaveValue('Review it every year.');

	// The proposal is reviewed side by side (#248): from the row's chip, and on the requirement page.
	await other.getByTestId('review-proposal').click();
	const review = other.getByTestId('gap-review');
	await expect(review.getByRole('table')).toContainText('It should be automated.');
	await expect(review.getByRole('table')).toContainText('Review it every year.');
	await expect(review.getByRole('button', { name: 'Edit, then save' })).toBeVisible();
	const href = await other.locator('a[href*="/findings/r/"]').first().getAttribute('href');
	await page.goto(href!);
	const onPage = page.getByTestId('rq-gap-review');
	await expect(onPage).toContainText('AI moved the advice out of the statement');
	await onPage.getByRole('button', { name: 'Accept the proposal' }).click();
	await expect(page.getByRole('status')).toContainText('proposal accepted');
	await expect(page.getByTestId('rq-gap-review')).toHaveCount(0);
	await page.goto(`/e/${e.id}/findings/conclusions?need=advice`);
	await expect(rows).toHaveCount(0);
	await page.goto(`/e/${e.id}/findings/report`);
	await expect(page.getByTestId('check-advice')).not.toHaveClass(/au-checks__fail/);
});
