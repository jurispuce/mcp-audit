import { ADMIN, expect, loginAs, sampleCopy, seed, test } from '../helpers';

test.beforeEach(async ({ page }) => {
	await seed(page.request);
	await loginAs(page, ADMIN);
});

test('event screen: mark held, evidence status with promise who and due, sorted open first (#52)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/run/events`);
	await page
		.getByTestId('run-event-Access and identity interview')
		.getByRole('link', { name: 'Open event' })
		.click();
	await expect(page.getByTestId('event-title')).toHaveText('Access and identity interview');
	await page.getByRole('button', { name: 'Mark held' }).click();
	await expect(page.getByTestId('event-status')).toHaveText('Held');

	const rows = page.getByRole('list', { name: 'Planned evidence' }).getByRole('listitem');
	await expect(rows).toHaveCount(2);
	await page.getByLabel('Status of Access review records for the last two cycles').selectOption('received');
	await expect(page.getByTestId('evidence-Access review records for the last two cycles')).toHaveAttribute(
		'data-status',
		'received'
	);
	// Received moves to the end: open items first.
	await expect(rows.first()).toContainText('Leaver list for 2026');

	await page.getByLabel('Status of Leaver list for 2026 with account disable dates').selectOption('promised');
	await expect(page.getByTestId('evidence-Leaver list for 2026 with account disable dates')).toHaveAttribute(
		'data-status',
		'promised'
	);
	await page.getByLabel('Promised by').fill('Head of IT');
	await page.getByLabel('Due').fill('2026-11-20');
	await page.getByRole('button', { name: 'Save promise' }).click();
	await expect(page.getByTestId('evidence-Leaver list for 2026 with account disable dates')).toContainText(
		'promised by Head of IT, due 2026-11-20'
	);
});

test('notes: "/" commands and "@" mentions by keyboard; a promise sets evidence promised; an unknown document is recorded as mentioned (#53)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/run/events/${e.events[0]!.id}`);
	const note = page.getByLabel('Note', { exact: true });

	// Plain note with a requirement mention containing spaces in its title search.
	await note.click();
	await note.pressSequentially('Reviews twice a year @access con');
	await expect(page.getByRole('listbox', { name: 'Mentions' })).toBeVisible();
	await page.keyboard.press('Enter');
	await expect(note).toHaveValue(/Reviews twice a year @Art\. 21\(2\)\(i\) $/);
	await note.press('Enter');
	await expect(page.getByTestId('note')).toHaveCount(1);
	await expect(page.getByTestId('note').first()).toContainText('00:00');

	// A promise mentioning a role and planned evidence.
	await note.pressSequentially('/prom');
	await page.keyboard.press('Enter');
	await expect(page.getByTestId('note-type')).toHaveText('Promise');
	await note.pressSequentially('@head');
	await page.keyboard.press('Enter');
	await note.pressSequentially('will send the @leaver list');
	await page.keyboard.press('Enter');
	await note.pressSequentially('by 2026-11-20');
	await note.press('Enter');
	await expect(page.getByRole('status')).toContainText('set to promised by Head of IT');
	await expect(page.getByTestId('evidence-Leaver list for 2026 with account disable dates')).toContainText(
		'promised by Head of IT (Ilze Kalniņa), due 2026-11-20'
	);

	// A suspected issue, and a document named but not received.
	await note.pressSequentially('/issue');
	await page.keyboard.press('Enter');
	await note.pressSequentially('no H1 review, they use an /doc');
	await page.keyboard.press('Enter');
	await page.keyboard.type('Onboarding checklist');
	await expect(page.getByRole('option', { name: /New document “Onboarding checklist”/ })).toBeVisible();
	await page.keyboard.press('Enter');
	await note.press('Enter');
	await expect(page.getByRole('status')).toContainText(
		'Onboarding checklist recorded as mentioned, not received'
	);
	await expect(page.getByTestId('note').nth(2)).toContainText('Suspected issue');
	await page.goto(`/e/${e.id}/setup/documents`);
	await expect(page.getByTestId('document-Onboarding checklist')).toContainText('Mentioned, not received');
});

test('notes: touch works too, choosing from the menu by tapping (#53)', async ({ page }) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/run/events/${e.events[0]!.id}`);
	const note = page.getByLabel('Note', { exact: true });
	await note.click();
	await note.pressSequentially('/');
	await page.getByRole('option', { name: /\/person/ }).click();
	await note.pressSequentially('ware');
	await page.getByRole('option', { name: /Warehouse manager/ }).click();
	await expect(note).toHaveValue('@Warehouse manager ');
	await note.pressSequentially('joins next time');
	await page.getByRole('button', { name: 'Save note' }).click();
	await expect(page.getByTestId('note')).toContainText('Warehouse manager');
});

test('capture files, link them to evidence with sufficiency; the Inbox lists what is not linked (#54, #55)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/run/events/${e.events[0]!.id}`);
	await page.locator('input[name="files"]:not([capture])').setInputFiles([
		{
			name: 'leavers-2026.csv',
			mimeType: 'text/csv',
			buffer: Buffer.from('name,left,disabled\nA,2026-03-01,2026-03-01\n')
		},
		{ name: 'whiteboard.jpg', mimeType: 'image/jpeg', buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) }
	]);
	await expect(page.getByRole('status')).toHaveText('2 files added.');

	await page.goto(`/e/${e.id}/run/inbox`);
	await expect(page.getByTestId('inbox-leavers-2026.csv')).toBeVisible();
	await expect(page.getByTestId('inbox-whiteboard.jpg')).toBeVisible();

	await page.goto(`/e/${e.id}/run/events/${e.events[0]!.id}`);
	const csv = page.getByTestId('artifact-leavers-2026.csv');
	await csv.getByRole('button', { name: 'Link to evidence' }).click();
	await csv.getByRole('checkbox', { name: /Leaver list for 2026 with account disable dates$/ }).check();
	await csv.getByLabel('Where (section, page, row, time)').fill('rows 2-41');
	await csv.getByLabel('Sufficiency').selectOption('partial');
	await csv.getByRole('button', { name: 'Link', exact: true }).click();
	await expect(csv.getByTestId('link')).toContainText('Partly supports');
	await expect(page.getByTestId('evidence-Leaver list for 2026 with account disable dates')).toHaveAttribute(
		'data-status',
		'partial'
	);
	// One artifact can support several items.
	await csv.getByRole('button', { name: 'Link to evidence' }).click();
	// Already linked items are shown as linked, not offered again (#126).
	await expect(
		csv.getByRole('checkbox', { name: /Leaver list for 2026 with account disable dates$/ })
	).toBeDisabled();
	await csv.getByRole('checkbox', { name: /Access review records for the last two cycles$/ }).check();
	await csv.getByRole('button', { name: 'Link', exact: true }).click();
	await expect(csv.getByTestId('link')).toHaveCount(2);
	await expect(page.getByTestId('evidence-Access review records for the last two cycles')).toHaveAttribute(
		'data-status',
		'received'
	);

	await page.goto(`/e/${e.id}/run/inbox`);
	await expect(page.getByTestId('inbox-leavers-2026.csv')).toHaveCount(0);
	await expect(page.getByTestId('inbox-whiteboard.jpg')).toBeVisible();
});

test('planned evidence not needed: removed with a reason and a note that keeps the point; Clarify with AI is offered (#121)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/run/events/${e.events[0]!.id}`);
	const row = page.getByTestId('evidence-Leaver list for 2026 with account disable dates');
	await expect(row.getByRole('button', { name: 'Clarify with AI' })).toBeVisible();
	await row
		.getByRole('button', { name: 'Not needed: Leaver list for 2026 with account disable dates' })
		.click();
	const form = page.getByTestId('not-needed-form');
	await form.getByLabel('Why it is not needed (optional)').fill('Covered by the access review');
	await form.getByLabel('Add a note to this event').check();
	await expect(form.getByLabel('Note to add')).toHaveValue('Leaver list for 2026 with account disable dates');
	await form.getByLabel('Note to add').fill('Ask how leavers are found in the access review');
	await form.getByRole('button', { name: 'Mark not needed' }).click();
	await expect(page.getByRole('status')).toContainText('marked not needed; the note is added');
	await expect(row).toHaveCount(0);
	await expect(page.getByTestId('note')).toContainText('Ask how leavers are found in the access review');
});

test('planned evidence has an EV code to mention in notes; on a wide screen the notes sit beside it (#122)', async ({
	page
}) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/run/events/${e.events[0]!.id}`);
	const row = page.getByTestId('evidence-Leaver list for 2026 with account disable dates');
	const code = (await row.getByTestId('evidence-ref').textContent())!.trim();
	expect(code).toMatch(/^EV-\d+$/);

	const evidence = await page.getByRole('heading', { name: 'Planned evidence' }).boundingBox();
	const notes = await page.getByRole('heading', { name: 'Notes', exact: true }).boundingBox();
	expect(notes!.x).toBeGreaterThan(evidence!.x + 300);

	const note = page.getByLabel('Note', { exact: true });
	await note.click();
	await note.pressSequentially(`Leaver list shown on screen, ${code}`);
	await note.press('Enter');
	await expect(page.getByTestId('note').first()).toContainText(code);
	await expect(page.getByTestId('note').first().locator('.au-muted')).toHaveText(code);
});

test('notes: edit text and type, mark a suspected issue false positive with a reason, reopen it (#127)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/run/events/${e.events[0]!.id}`);
	const note = page.getByLabel('Note', { exact: true });
	await note.click();
	await note.pressSequentially('/issue');
	await page.keyboard.press('Enter');
	await note.pressSequentially('No review of admin accounts');
	await note.press('Enter');
	const row = page.getByTestId('note').first();
	await expect(row).toContainText('Suspected issue');

	await row.getByRole('button', { name: 'Mark false positive: No review of admin accounts' }).click();
	await page.getByTestId('close-note').getByRole('button', { name: 'Mark false positive' }).click();
	// The reason is required.
	await expect(page.getByTestId('close-note')).toBeVisible();
	await page.getByLabel('Why it is a false positive').fill('Admins reviewed quarterly, record seen');
	await page.getByTestId('close-note').getByRole('button', { name: 'Mark false positive' }).click();
	await expect(row.getByTestId('note-closed')).toHaveText('False positive');
	await expect(row).toContainText('Admins reviewed quarterly, record seen');

	await row.getByRole('button', { name: 'Reopen note No review of admin accounts' }).click();
	await expect(row.getByTestId('note-closed')).toHaveCount(0);

	await row.getByRole('button', { name: 'Edit note No review of admin accounts' }).click();
	const edit = page.getByTestId('edit-note');
	await edit.getByLabel('Note text').fill('Admin accounts reviewed quarterly');
	await edit.getByLabel('Type').selectOption('note');
	await edit.getByRole('button', { name: 'Save note' }).click();
	await expect(row).toContainText('Admin accounts reviewed quarterly');
	await expect(row).not.toContainText('Suspected issue');
});

test('link a file to several planned evidence items at once, found by search, or add one when none fits (#126)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/run/events/${e.events[0]!.id}`);
	await page
		.locator('input[name="files"]:not([capture])')
		.setInputFiles([
			{ name: 'screen.png', mimeType: 'image/png', buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]) }
		]);
	const file = page.getByTestId('artifact-screen.png');
	await file.getByRole('button', { name: 'Link to evidence' }).click();
	const picker = file.getByRole('dialog', { name: 'Link to planned evidence' });
	await expect(picker.getByText('This event')).toBeVisible();
	await picker.getByRole('checkbox', { name: /Leaver list for 2026 with account disable dates$/ }).check();
	await picker.getByRole('checkbox', { name: /Access review records for the last two cycles$/ }).check();
	await picker.getByRole('button', { name: 'Link to 2 items' }).click();
	await expect(page.getByRole('status')).toContainText('Linked to 2 planned evidence items');
	await expect(file.getByTestId('link')).toHaveCount(2);

	await file.getByRole('button', { name: 'Link to evidence' }).click();
	await picker.getByLabel('Find planned evidence').fill('MFA settings screenshot');
	await expect(picker).toContainText('No planned evidence matches');
	await picker.getByRole('button', { name: 'Add planned evidence and link' }).first().click();
	await expect(picker.getByLabel('What it shows')).toHaveValue('MFA settings screenshot');
	await picker
		.getByTestId('picker-new')
		.getByRole('button', { name: 'Add planned evidence and link' })
		.click();
	await expect(page.getByRole('status')).toContainText('added and linked');
	await expect(page.getByTestId('evidence-MFA settings screenshot')).toHaveAttribute(
		'data-status',
		'received'
	);
});

test('paste a screenshot into a note: shown before saving, stored as evidence of the event, shown in the note (#124)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/run/events/${e.events[0]!.id}`);
	const note = page.getByLabel('Note', { exact: true });
	await note.click();
	await note.evaluate((el) => {
		const dt = new DataTransfer();
		const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7]);
		dt.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
		el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
	});
	const pasted = page.getByTestId('pasted-images');
	await expect(pasted.getByRole('img')).toHaveCount(1);
	await expect(pasted).toContainText(/Screenshot \d{4}-\d{2}-\d{2} \d{2}\.\d{2}\.png/);
	await note.pressSequentially('MFA settings shown on screen');
	await note.press('Enter');
	await expect(page.getByRole('status')).toContainText('Note saved.');
	await expect(pasted).toHaveCount(0);
	const saved = page.getByTestId('note').first();
	await expect(saved).toContainText('MFA settings shown on screen');
	await expect(saved.locator('.au-note__images img')).toHaveCount(1);
	await expect(page.getByTestId(/^artifact-Screenshot /)).toHaveCount(1);
});

test('Run, Evidence: all planned evidence across events, filtered in the address, status changed from the row (#132)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/run/evidence`);
	const rows = page.getByRole('list', { name: 'All planned evidence' }).getByRole('listitem');
	const total = await rows.count();
	expect(total).toBeGreaterThan(1);
	await expect(page.getByTestId('evidence-counts')).toContainText(`${total} of ${total}`);

	await page.getByText('Filter', { exact: true }).click();
	await page.getByLabel('Search planned evidence').fill('leaver');
	await page.getByRole('button', { name: 'Show' }).click();
	await expect(page).toHaveURL(/q=leaver/);
	await expect(rows).toHaveCount(1);
	const row = rows.first();
	await expect(row).toContainText('Leaver list for 2026');
	await row.getByLabel(/^Status of EV-\d+$/).selectOption('received');
	await expect(row).toHaveAttribute('data-status', 'received');

	await page.goto(`/e/${e.id}/run/evidence?status=open`);
	await expect(page.getByText('Leaver list for 2026 with account disable dates')).toHaveCount(0);
});

test('evidence that will not be provided is closed with a reason, as a limitation, and step 4.3 shows what is still open (#193)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	// Where step 4.3 leads while evidence is still expected (the overview test checks the link).
	await page.goto(`/e/${e.id}/run/evidence?status=waiting`);
	const rows = page.getByRole('list', { name: 'All planned evidence' }).getByRole('listitem');
	const open = await rows.count();
	expect(open).toBeGreaterThan(1);

	// The text takes the row's wide column, not the narrow one the box sits in.
	const first = rows.first();
	const box = await first.getByRole('link').first().boundingBox();
	expect(box!.width).toBeGreaterThan(300);
	// One at a time: choosing Will not be provided asks why first.
	await first.getByLabel(/^Status of EV-\d+$/).selectOption('missing');
	await first.getByLabel('Why it will not be provided').fill('The auditee has no such record.');
	await first.getByRole('button', { name: 'Close it' }).click();
	await expect(page.getByRole('status')).toHaveText('Evidence updated.');
	await expect(rows).toHaveCount(open - 1);

	// Several at once, recorded as a new limitation.
	const close = page.getByTestId('close-evidence');
	await rows
		.nth(0)
		.getByLabel(/^Select EV-\d+ to close$/)
		.check();
	await rows
		.nth(1)
		.getByLabel(/^Select EV-\d+ to close$/)
		.check();
	await close.getByLabel('Why it will not be provided').fill('Not handed over by the end of fieldwork.');
	await close.getByLabel('Record it as').selectOption('new');
	await close.getByRole('button', { name: 'Close 2 as will not be provided' }).click();
	await expect(page.getByRole('status')).toContainText(
		'2 closed as will not be provided. Recorded as limitation L-'
	);
	await expect(rows).toHaveCount(open - 3);

	await page.goto(`/e/${e.id}/run/evidence?status=missing`);
	await expect(rows).toHaveCount(3);
	await expect(rows.first()).toContainText('will not be provided:');
});

test('Run, Evidence: provide the evidence on the row, judged by the auditor; the status follows (#198)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/run/evidence?status=waiting`);
	const rows = page.getByRole('list', { name: 'All planned evidence' }).getByRole('listitem');
	const row = rows.first();
	const ref = (await row.locator('.au-ref').first().textContent())!.trim();
	await row.getByRole('button', { name: `Add evidence for ${ref}` }).click();
	const form = page.getByTestId(`add-evidence-${ref}`);
	await form.getByLabel('Note', { exact: true }).fill('The CTO showed the export on screen.');
	await form.getByLabel('Files').setInputFiles({
		name: 'export.txt',
		mimeType: 'text/plain',
		buffer: Buffer.from('Export of accounts, 2026-12-03.')
	});
	await form.getByLabel(`How well it shows ${ref}`).selectOption('supports');
	await form.getByRole('button', { name: 'Add as evidence' }).click();
	await expect(page.getByRole('status')).toContainText('Added as evidence:');
	// Received now, so no longer listed as still expected; its status shows received.
	await page.goto(`/e/${e.id}/run/evidence?q=${encodeURIComponent(ref)}`);
	const done = page.getByTestId(`register-${ref}`);
	await expect(done).toHaveAttribute('data-status', 'received');
	await expect(done.getByLabel(`Status of ${ref}`)).toHaveValue('received');
	await expect(done).toContainText('export.txt');
});

test('a mentioned document arrives: add its file or its text, and it is received in place (#137)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/run/events/${e.events[0]!.id}`);
	const note = page.getByLabel('Note', { exact: true });
	for (const name of ['Leaver procedure', 'DORA clause answer']) {
		await note.click();
		await note.pressSequentially('They will send /doc');
		await page.keyboard.press('Enter');
		await page.keyboard.type(name);
		await expect(page.getByRole('option', { name: new RegExp(`New document “${name}”`) })).toBeVisible();
		await page.keyboard.press('Enter');
		await note.press('Enter');
		await expect(page.getByRole('status')).toContainText(`${name} recorded as mentioned, not received`);
	}

	const proc = page.getByTestId('artifact-Leaver procedure');
	await expect(proc).toContainText('Mentioned, not received');
	await proc.getByRole('button', { name: 'Add the file of Leaver procedure' }).click();
	await proc.getByLabel('File of Leaver procedure').setInputFiles({
		name: 'leaver-procedure.txt',
		mimeType: 'text/plain',
		buffer: Buffer.from('Leavers are disabled on their last day.')
	});
	await proc.getByRole('button', { name: 'Add the file' }).click();
	await expect(page.getByRole('status')).toContainText('Leaver procedure received');
	const received = page.getByTestId('artifact-leaver-procedure.txt');
	await expect(received).not.toContainText('Mentioned, not received');
	await expect(received.getByRole('button', { name: 'Link to evidence' })).toBeVisible();

	const dora = page.getByTestId('artifact-DORA clause answer');
	await dora.getByRole('button', { name: 'Add DORA clause answer as text' }).click();
	await dora.getByLabel('Text of DORA clause answer').fill('Clause 12 covers the exit rights.');
	await dora.getByLabel('Received from (optional)').fill('CEO by email');
	await dora.getByRole('button', { name: 'Add as text' }).click();
	await expect(page.getByRole('status')).toContainText('DORA clause answer received as text');
});

test('edit an evidence link: from supports to partly supports, and the evidence follows (#141)', async ({
	page
}) => {
	const e = await sampleCopy(page.request);
	await page.goto(`/e/${e.id}/run/events/${e.events[0]!.id}`);
	await page
		.locator('input[name="files"]:not([capture])')
		.setInputFiles([{ name: 'register.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b\n1,2\n') }]);
	const file = page.getByTestId('artifact-register.csv');
	await file.getByRole('button', { name: 'Link to evidence' }).click();
	await file.getByRole('checkbox', { name: /Leaver list for 2026 with account disable dates$/ }).check();
	await file.getByRole('button', { name: 'Link', exact: true }).click();
	const evidence = page.getByTestId('evidence-Leaver list for 2026 with account disable dates');
	await expect(evidence).toHaveAttribute('data-status', 'received');

	await file.getByRole('button', { name: /^Edit link register\.csv to Leaver list/ }).click();
	const form = file.getByTestId('edit-link');
	await form.getByLabel('Sufficiency').selectOption('partial');
	await form.getByLabel('Where (section, page, row, time)').fill('rows 2-41');
	await form.getByRole('button', { name: 'Save link' }).click();
	await expect(page.getByRole('status')).toContainText('Link saved.');
	await expect(file.getByTestId('link')).toContainText('Partly supports');
	await expect(file.getByTestId('link')).toContainText('rows 2-41');
	await expect(evidence).toHaveAttribute('data-status', 'partial');
});
