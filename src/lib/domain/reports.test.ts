import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppDatabase } from '#lib/db/client.ts';
import { createTestDatabase } from '#lib/db/test-db.ts';
import { extractText, uploadArtifacts } from './artifacts';
import {
	findingScaleOf,
	getEngagement,
	setReportBasis,
	updateEngagement,
	type Engagement
} from './engagements';
import { addEvidenceLink, addNote } from './execution';
import { approveFinding, saveDraft, unitCards } from './findings';
import { listEvents, listEvidence, updateEvidence } from './planning';
import {
	buildFindingsReport,
	buildPostEventReport,
	exportCapTemplate,
	exportFindingsReport,
	exportPostEventReport,
	reportChecks
} from './reports';
import { seedTestData } from './seed';
import type { Actor } from './write';

let app: AppDatabase;
let human: Actor;
let e: Engagement;
let dir: string;
const value = (code: string) => findingScaleOf(app, e.id).find((v) => v.code === code)!.id;

beforeEach(async () => {
	app = createTestDatabase();
	dir = mkdtempSync(path.join(tmpdir(), 'mcpa-rep-'));
	const seeded = await seedTestData(app, { TEST_SEED_ENABLED: 'true', DATA_DIR: dir });
	human = { userId: seeded.users[0]!.id, channel: 'ui' };
	// The sample reports in Latvian; these tests read the English template first.
	e = updateEngagement(app, human, seeded.engagement.id, seeded.engagement.version, {
		report_language: 'en'
	});
});
afterEach(() => {
	app.close();
	rmSync(dir, { recursive: true, force: true });
});

describe('post-event report (#56)', () => {
	it('lists received, outstanding and agreed follow-ups; no suspected issues, sufficiency or criticality', async () => {
		const ev = listEvents(app, e.id)[0]!;
		const items = listEvidence(app, e.id, { eventId: ev.id });
		const leavers = items.find((x) => x.text.startsWith('Leaver'));
		const reviews = items.find((x) => x.text.startsWith('Access review'));
		const [up] = await uploadArtifacts(
			app,
			human,
			path.join(dir, 'files'),
			e.id,
			[{ name: 'review.csv', type: 'text/csv', bytes: new TextEncoder().encode('a,b') }],
			{ eventId: ev.id }
		);
		addEvidenceLink(app, human, e.id, {
			artifactId: up!.artifact!.id,
			evidenceItemId: leavers!.id,
			sufficiency: 'contradicts'
		});
		updateEvidence(app, human, e.id, reviews!.id, reviews!.version, {
			status: 'promised',
			promised_by: 'Head of IT',
			promised_due: '2026-11-20'
		});
		addNote(app, human, e.id, ev.id, {
			type: 'issue',
			text: 'Three leavers still active SECRET',
			mentions: []
		});
		const r = buildPostEventReport(app, e.id, ev.id);
		const m = r.markdown;
		expect(m).toContain('# Post-event report');
		expect(m).toContain('**Event:** Access and identity interview (Interview)');
		expect(m).toMatch(
			/\| EV-\d+ Leaver list for 2026 with account disable dates \| Head of IT \(Ilze Kalniņa\) \| review\.csv \|/
		);
		expect(m).toMatch(
			/\| EV-\d+ Access review records for the last two cycles \| Head of IT \| 2026-11-20 \|/
		);
		expect(m).toContain('- Art. 21(2)(i)');
		for (const banned of ['SECRET', 'contradicts', 'Contradicts', 'High', 'high', 'criticality'])
			expect(m).not.toContain(banned);
		updateEngagement(app, human, e.id, e.version, { report_language: 'lv' });
		expect(buildPostEventReport(app, e.id, ev.id).markdown).toContain('# Pārskats pēc tikšanās');
		const pdf = await exportPostEventReport(app, human, path.join(dir, 'files'), e.id, ev.id, 'pdf');
		expect(pdf).toMatchObject({ kind: 'generated_report' });
		expect(pdf.filename).toMatch(/^post-event-report-/);
	});
});

describe('findings report in ten parts (#59, #165)', () => {
	function conclude() {
		const cards = unitCards(app, e.id);
		const i = cards.find((c) => c.refCode === 'Art. 21(2)(i)')!;
		const leavers = i.evidence[0]!;
		updateEvidence(
			app,
			human,
			e.id,
			leavers.id,
			listEvidence(app, e.id).find((x) => x.id === leavers.id)!.version,
			{
				status: 'received'
			}
		);
		const nc = saveDraft(app, human, e.id, i.unitId, {
			findingValueId: value('major'),
			statement: 'Three leaver accounts were still active after 30 days.',
			rationale: 'The control is absent for contractors.',
			recommendation: 'Disable accounts on the last working day.',
			priority: 'high',
			evidenceItemIds: [leavers.id]
		});
		approveFinding(app, human, e.id, nc.id);
		const a = cards.find((c) => c.refCode === 'Art. 21(2)(a)')!;
		approveFinding(
			app,
			human,
			e.id,
			saveDraft(app, human, e.id, a.unitId, {
				findingValueId: value('cp'),
				statement: 'Risk analysis is reviewed every quarter.'
			}).id
		);
		const b = cards.find((c) => c.refCode === 'Art. 21(2)(b)')!;
		approveFinding(
			app,
			human,
			e.id,
			saveDraft(app, human, e.id, b.unitId, {
				findingValueId: value('na'),
				rationale: 'No incident log provided.'
			}).id
		);
		const c = cards.find((x) => x.refCode === 'Art. 21(2)(c)')!;
		saveDraft(app, human, e.id, c.unitId, {
			findingValueId: value('obs'),
			statement: 'The continuity plan was last tested in 2023.',
			priority: 'medium'
		});
		return { nc };
	}

	it('has the ten parts in order, for management, process owners and the next auditor', () => {
		conclude();
		const md = buildFindingsReport(app, e.id).markdown;
		const parts = [...md.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
		expect(parts).toEqual([
			'0. Document control',
			'1. Executive summary',
			'2. Objective, scope and criteria',
			'3. Method, team and evidence base',
			'4. Limitations',
			'5. Results per requirement',
			'6. Findings register',
			'7. Corrective action plan',
			'8. Conclusion',
			'Annex A. Evidence register',
			'Annex B. Interviews',
			'Annex C. Observations on site',
			'Annex D. Request status',
			'Annex E. Abbreviations',
			'Annex F. Sign-off'
		]);
		expect(md).toMatch(/^# Audit report\n/);
		expect(md).toContain('**Report version:** 1.0');
		expect(md).toContain('| 1.0 | ');
		// Page one: the verdict (not written yet), the numbers, top findings, priority actions, strengths.
		expect(md).toContain('The lead auditor has not written the verdict yet.');
		expect(md).toContain(
			'Of 8 requirements: 1 not verified, 1 conforms, 1 major non-conformity, 5 not concluded.'
		);
		expect(md).toMatch(
			/\*\*Top findings\*\*\n\n\| Finding \| Grade \| Requirement \| What was found \|\n\| --- \| --- \| --- \| --- \|\n\| F-01 \| MaN Major non-conformity \| Art\. 21\(2\)\(i\) .* \| Three leaver accounts/
		);
		expect(md).toContain('1. High: F-01 Disable accounts on the last working day.');
		expect(md).toContain('**Strengths**');
		expect(md).toContain('Risk analysis is reviewed every quarter.');
		// The grading scale is defined before the findings.
		expect(md.indexOf('### Grading scale')).toBeLessThan(md.indexOf('## 6. Findings register'));
		expect(md).toContain('| NV | No reasonable assurance | Not verified: could not be assessed.');
		// Not verified names the limitation made when it was approved; the draft observation is not in.
		expect(md).toMatch(/\| L-1 \| Art\. 21\(2\)\(b\) .*not verified\. \| No incident log provided\. \|/);
		expect(md).toMatch(/\| R-\d\d \| .* \| nis2 Art\. 21\(2\)\(b\) \| .* \| NV Not verified \| L-1 \|/);
		expect(md).not.toContain('The continuity plan was last tested');
		// The register: statement, why, recommendation and priority apart, as a table per finding (#232).
		expect(md).toContain('### F-01 · MaN Major non-conformity · Art. 21(2)(i) ');
		expect(md).toContain('| Statement | Three leaver accounts were still active after 30 days. |');
		// What it was audited against (#259): the clause, the criteria document with its edition, what it asks.
		expect(md).toContain(
			'| Requirement | Art. 21(2)(i) Human resources security, access control and asset management, NIS 2 Directive (EU) 2022/2555 (nis2): human resources security, access control policies and asset management; |'
		);
		expect(md).toMatch(
			/\| Criteria \| Version \| Requirements selected \|\n\| --- \| --- \| --- \|\n\| NIS 2 Directive \(EU\) 2022\/2555 \(nis2\) \| 2022 \| /
		);
		expect(md).toContain('| Why this grade | The control is absent for contractors. |');
		expect(md).toContain('| Recommendation | Disable accounts on the last working day. |');
		expect(md).toContain('| Priority | High |');
		// The corrective action plan: the auditee's columns blank in v1.0.
		expect(md).toContain('| Statement of the non-conformity | Three leaver accounts');
		expect(md).toContain('| Root cause | |');
		expect(md).toContain('The lead auditor has not written the conclusion yet.');
		expect(md).toMatch(/\| Lead auditor \| .+ \| \| \|/);
	});

	it('includes drafts only when asked, marked DRAFT, and lists observations for information in the plan', () => {
		conclude();
		const r = buildFindingsReport(app, e.id, { includeDrafts: true });
		expect(r.markdown).toMatch(/^# Audit report \(DRAFT\)/);
		expect(r.markdown).toContain('The continuity plan was last tested in 2023.');
		expect(r.markdown).toMatch(
			/Observations and opportunities for improvement, for information:\n\n- F-\d\d · O ·/
		);
		expect(r).toMatchObject({ approved: 3, drafts: 1, draft: true });
	});

	it('moves a long matrix to a spreadsheet annex with totals by area, and exports the action plan', async () => {
		conclude();
		const r = buildFindingsReport(app, e.id, { matrixLimit: 3, matrixFile: 'm.xlsx' });
		expect(r.markdown).toContain('The full matrix is in the spreadsheet annex m.xlsx. Totals by area:');
		expect(r.markdown).toMatch(/\| Area \| .*Conforms.* \|\n\| --- \|/);
		expect(r.matrix!.rows[0]).toEqual(['ID', 'Requirement', 'Source', 'Evidence', 'Status', 'Finding']);
		expect(r.matrix!.rows).toHaveLength(9);
		const cap = await exportCapTemplate(app, human, path.join(dir, 'files'), e.id);
		expect(cap.filename).toMatch(/^corrective-action-plan-.*\.xlsx$/);
		expect(
			(
				await extractText(
					readFileSync(path.join(dir, 'files', cap.fileHash!.slice(0, 2), cap.fileHash!)),
					cap.filename!
				)
			).text
		).toContain('Three leaver accounts');
		const pdf = await exportFindingsReport(app, human, path.join(dir, 'files'), e.id, 'pdf');
		const bytes = readFileSync(path.join(dir, 'files', pdf.fileHash!.slice(0, 2), pdf.fileHash!));
		expect((await extractText(new Uint8Array(bytes), 'r.pdf')).text).toContain('Major non-conformity');
	});

	it('exports one self-contained HTML file: overview first, every code linked and linked back (#238)', async () => {
		conclude();
		const a = await exportFindingsReport(app, human, path.join(dir, 'files'), e.id, 'html');
		expect(a).toMatchObject({ mimeType: 'text/html' });
		expect(a.filename).toMatch(/^findings-report-.*\.html$/);
		const html = readFileSync(path.join(dir, 'files', a.fileHash!.slice(0, 2), a.fileHash!), 'utf8');
		// Nothing from the network: no external scripts, styles, images or fonts.
		expect(html).not.toMatch(/<(script|link|img|iframe)[^>]+(src|href)=/i);
		expect(html).not.toMatch(/url\(|@import|https?:\/\//);
		// Every link inside the file has its target.
		const ids = new Set([...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
		const targets = [...html.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
		expect(targets.length).toBeGreaterThan(10);
		expect(targets.filter((t) => !ids.has(t))).toEqual([]);
		// The overview comes before part 0, with the counts and a row per requirement.
		expect(html.indexOf('id="overview"')).toBeLessThan(html.indexOf('0. Document control'));
		expect(html).toContain('data-dim="result" data-value="Major non-conformity"');
		expect(html.match(/<tr data-result=/g)).toHaveLength(8);
		// F-01 is defined in part 6, linked from page one and part 5, and lists where it is cited.
		expect(html).toMatch(/<h3 id="F-01">/);
		expect(html).toMatch(/<a href="#F-01">F-01<\/a>/);
		expect(html).toMatch(
			/<h3 id="F-01">[^]*?<\/h3><span class="cited">Cited by: [^<]*<a href="#(part-\d+|R-\d\d)">/
		);
		// The limitation is a row of part 4, cited by its requirement's row.
		expect(html).toMatch(/<tr id="L-1">/);
		expect(html).toMatch(/<tr id="R-\d\d">[^]*?<a href="#L-1">L-1<\/a>/);
	});

	it('runs the six checks before sending, each saying what fails', () => {
		conclude();
		const before = Object.fromEntries(reportChecks(app, e.id).map((c) => [c.key, c]));
		expect(before.verdict!.problems).toEqual([
			'The verdict is not written.',
			'5 of 8 requirements are not concluded yet.'
		]);
		expect(before.findings!.ok).toBe(true);
		expect(before.conformities!.problems).toEqual([
			'F-02 Art. 21(2)(a) conforms without confirmed evidence.'
		]);
		expect(before.scope!.problems).toContain('The objective is not written.');
		expect(before.control!.problems).toContain('The distribution is not written.');
		setReportBasis(app, human, e.id, {
			objective: 'Annual review',
			exclusions: 'None',
			distribution: 'Board',
			classification: 'Confidential',
			verdict: 'The leaver process needs attention.'
		});
		const after = Object.fromEntries(reportChecks(app, e.id).map((c) => [c.key, c]));
		expect(after.scope!.ok).toBe(true);
		expect(after.control!.ok).toBe(true);
		expect(buildFindingsReport(app, e.id).markdown).toContain('The leaver process needs attention.');
	});

	it('reads in Latvian with the same structure', () => {
		conclude();
		updateEngagement(app, human, e.id, getEngagement(app, e.id).version, { report_language: 'lv' });
		const lv = buildFindingsReport(app, e.id).markdown;
		expect(lv).toMatch(/^# Audita ziņojums\n/);
		expect(lv).toContain('## 1. Kopsavilkums vadībai');
		expect(lv).toContain('## 7. Korektīvo darbību plāns');
		expect(lv).toContain('| Pamatcēlonis | |');
		expect(lv).toContain('**Stiprās puses**');
	});
});

describe('templates for the report basis (#230)', () => {
	it('fills them from the engagement, with Confidential until the auditee defines a scheme', async () => {
		const { reportBasisTemplates } = await import('./report-basis');
		const before = reportBasisTemplates(app, e.id);
		expect(before.objective).toContain(e.auditeeName);
		expect(before.objective).toMatch(/\[the management review/);
		expect(before.exclusions).toMatch(/^None: every selected requirement/);
		expect(before.independence).toContain('nobody audited their own work');
		expect(before.method).toMatch(/^Review of \d+ documents? provided by/);
		expect(before.classification).toBe('Confidential. Shared only with the people named under Distribution.');

		const { addInternal } = await import('./internal');
		const scheme = addInternal(app, human, e.id, {
			title: 'All information is classified as PUBLIC, INTERNAL, CONFIDENTIAL or RESTRICTED'
		});
		addInternal(app, human, e.id, { title: 'Restricted data is encrypted at rest' });
		const after = reportBasisTemplates(app, e.id);
		expect(after.classification).toBe(
			`CONFIDENTIAL, under ${e.auditeeName}'s classification scheme (${scheme.refCode}); handled as that level requires.`
		);
	});
});
