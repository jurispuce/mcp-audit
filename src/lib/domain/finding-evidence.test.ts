import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppDatabase } from '#lib/db/client.ts';
import { createTestDatabase } from '#lib/db/test-db.ts';
import { listArtifacts } from './artifacts';
import { findingScaleOf, type Engagement } from './engagements';
import { listLinks } from './execution';
import { addFindingEvidence, addItemEvidence, addUnitsEvidence } from './finding-evidence';
import { ForbiddenError } from './errors';
import {
	acceptRevision,
	approveFinding,
	proposeFinding,
	rejectRevision,
	saveDraft,
	unitCard,
	unitCards
} from './findings';
import { coverage, listEvents, listEvidence, updateEvidence } from './planning';
import { requirementsToReport } from './report-readiness';
import { buildFindingsReport } from './reports';
import { buildAuditPlan } from './audit-plan';
import { seedTestData } from './seed';
import type { Actor } from './write';

let app: AppDatabase;
let dir: string;
let files: string;
let e: Engagement;
let human: Actor;
const previous = process.env.DATA_DIR;
const bytes = (t: string) => new TextEncoder().encode(t);

beforeEach(async () => {
	dir = mkdtempSync(path.join(tmpdir(), 'mcpa-fev-'));
	process.env.DATA_DIR = dir;
	files = path.join(dir, 'files');
	app = createTestDatabase();
	const seeded = await seedTestData(app, { TEST_SEED_ENABLED: 'true', DATA_DIR: dir });
	e = seeded.engagement;
	human = { userId: seeded.users.find((u) => u.role === 'admin')!.id, channel: 'ui' };
});
afterEach(() => {
	app.close();
	rmSync(dir, { recursive: true, force: true });
	process.env.DATA_DIR = previous;
});

describe('evidence added while deciding a finding (#179)', () => {
	it('stores a note and a screenshot as documents with IDs, linked as confirmed to the planned evidence', async () => {
		const c = unitCards(app, e.id).find((x) => x.evidence.length)!;
		const item = c.evidence[0]!;
		const obs = findingScaleOf(app, e.id).find((v) => v.code === 'obs')!;
		saveDraft(app, human, e.id, c.unitId, { findingValueId: obs.id, rationale: 'x' });
		const r = await addFindingEvidence(app, human, files, e.id, c.unitId, {
			note: 'The CTO showed the baseline in the MDM console; 2 of 40 laptops lack it.',
			files: [{ name: 'mdm.png', type: 'image/png', bytes: bytes('png mdm') }],
			itemIds: [item.id],
			sufficiency: 'partial'
		});
		expect(r.artifacts.map((a) => a.registerCode)).toEqual([
			expect.stringMatching(/^SYS-\d\d$/),
			expect.stringMatching(/^SYS-\d\d$/)
		]);
		expect(r.artifacts[1]!.displayName).toMatch(/^Auditor's note on /);
		// Evidence for the finding, so the Documents step does not count it as without a kind (#189).
		expect(r.artifacts.map((a) => a.kind)).toEqual(['evidence', 'record']);
		const links = listLinks(app, e.id).filter(
			(l) => l.evidenceItemId === item.id && r.artifacts.some((a) => a.id === l.artifactId)
		);
		expect(links.map((l) => [l.status, l.sufficiency])).toEqual([
			['confirmed', 'partial'],
			['confirmed', 'partial']
		]);
		expect(listEvidence(app, e.id).find((x) => x.id === item.id)!.status).toMatch(/partial|received/);
		expect(
			unitCard(app, e.id, c.unitId).evidence[0]!.links.some(
				(l) => l.artifactCode === r.artifacts[0]!.registerCode
			)
		).toBe(true);
	});

	it('adds new planned evidence on the requirement’s held event, or a Findings review event, and names it in the finding', async () => {
		const c = unitCards(app, e.id).find((x) => x.evidence.length)!;
		const obs = findingScaleOf(app, e.id).find((v) => v.code === 'obs')!;
		saveDraft(app, human, e.id, c.unitId, { findingValueId: obs.id, evidenceItemIds: [c.evidence[0]!.id] });
		const before = listEvents(app, e.id).length;
		const r = await addFindingEvidence(app, human, files, e.id, c.unitId, {
			note: 'Baseline document received by email.',
			newItem: 'Configuration baseline for laptops'
		});
		const added = listEvidence(app, e.id).find((x) => x.id === r.itemIds[0])!;
		expect(added).toMatchObject({ text: 'Configuration baseline for laptops', status: 'received' });
		expect(listEvents(app, e.id).length).toBeGreaterThanOrEqual(before);
		const f = unitCard(app, e.id, c.unitId).finding!;
		expect(f.evidenceItemIds).toEqual(expect.arrayContaining([c.evidence[0]!.id, added.id]));
	});

	it('refuses nothing to add and a missing choice when the unit has planned evidence; an approved finding takes evidence and stays approved (#206)', async () => {
		const c = unitCards(app, e.id).find((x) => x.evidence.length)!;
		await expect(addFindingEvidence(app, human, files, e.id, c.unitId, { note: '  ' })).rejects.toThrow(
			/Write a note or add a file/
		);
		await expect(addFindingEvidence(app, human, files, e.id, c.unitId, { note: 'x' })).rejects.toThrow(
			/Choose the planned evidence/
		);
		const ai = { userId: human.userId, agent: 'Claude', channel: 'mcp' as const };
		await expect(
			addFindingEvidence(app, ai, files, e.id, c.unitId, { note: 'x', newItem: 'y' })
		).rejects.toThrow();
		const na = findingScaleOf(app, e.id).find((v) => v.code === 'na')!;
		approveFinding(app, human, e.id, saveDraft(app, human, e.id, c.unitId, { findingValueId: na.id }).id);
		const before = unitCard(app, e.id, c.unitId).finding!;
		await addFindingEvidence(app, human, files, e.id, c.unitId, { note: 'x', itemIds: [c.evidence[0]!.id] });
		const after = unitCard(app, e.id, c.unitId).finding!;
		expect(after).toMatchObject({ status: 'approved', evidenceItemIds: before.evidenceItemIds });
		expect(after.value?.code).toBe('na');
	});
});

describe('notes with references, and meetings outside the plan (#181, #182)', () => {
	it('links documents and planned evidence the note references', async () => {
		const c = unitCards(app, e.id).find((x) => x.evidence.length)!;
		const doc = listArtifacts(app, e.id).find((a) => a.state === 'received')!;
		const r = await addFindingEvidence(app, human, files, e.id, c.unitId, {
			note: `See @${doc.displayName} section 2.`,
			mentionedItemIds: [c.evidence[0]!.id, 'not-of-this-unit'],
			documentIds: [doc.id]
		});
		expect(r.itemIds).toEqual([c.evidence[0]!.id]);
		expect(r.artifacts.map((a) => a.id)).toContain(doc.id);
		expect(
			listLinks(app, e.id).some((l) => l.artifactId === doc.id && l.evidenceItemId === c.evidence[0]!.id)
		).toBe(true);
	});

	it('records a meeting outside the plan as a held event with its ID, its note and received evidence', async () => {
		const c = unitCards(app, e.id).find((x) => x.evidence.length)!;
		await expect(
			addFindingEvidence(app, human, files, e.id, c.unitId, {
				note: 'x',
				meeting: { title: '', date: '2026-12-08', format: 'interview' }
			})
		).rejects.toThrow(/Name the meeting/);
		const r = await addFindingEvidence(app, human, files, e.id, c.unitId, {
			note: 'The CTO showed the merge approval settings.',
			files: [{ name: 'approvals.png', type: 'image/png', bytes: bytes('png approvals') }],
			meeting: { title: 'Call with the CTO', date: '2026-12-08', format: 'interview', participants: 'CTO' }
		});
		expect(r.meeting!.registerCode).toMatch(/^ITV-\d\d$/);
		const ev = listEvents(app, e.id).find((x) => x.id === r.meeting!.id)!;
		expect(ev).toMatchObject({ title: 'Call with the CTO', status: 'held', date: '2026-12-08' });
		const item = listEvidence(app, e.id).find((x) => x.id === r.itemIds[0])!;
		expect(item).toMatchObject({ eventId: ev.id, status: 'received', kind: 'testimony' });
		const { listNotes } = await import('./execution');
		expect(listNotes(app, e.id, { eventId: ev.id }).map((n) => n.text)).toEqual([
			'The CTO showed the merge approval settings.'
		]);
		expect(r.artifacts[0]!.eventId).toBe(ev.id);
	});
});

describe('evidence provided on its planned evidence row (#198)', () => {
	it('with a chosen sufficiency: confirmed links, the status follows, a closed item opens again', async () => {
		const c = unitCards(app, e.id).find((x) => x.evidence.length)!;
		const item = c.evidence[0]!;
		const obs = findingScaleOf(app, e.id).find((v) => v.code === 'obs')!;
		saveDraft(app, human, e.id, c.unitId, { findingValueId: obs.id, rationale: 'x' });
		const x = listEvidence(app, e.id).find((y) => y.id === item.id)!;
		updateEvidence(app, human, e.id, x.id, x.version, { status: 'missing', closed_reason: 'Refused' });

		await expect(
			addItemEvidence(app, { ...human, channel: 'mcp', agent: 'AI' }, files, e.id, item.id, {
				note: 'x',
				sufficiency: 'supports'
			})
		).rejects.toThrow(ForbiddenError);
		await expect(
			addItemEvidence(app, human, files, e.id, item.id, { sufficiency: 'supports' })
		).rejects.toThrow(/Write a note or add a file/);
		const r = await addItemEvidence(app, human, files, e.id, item.id, {
			note: 'The export was shown on screen after all.',
			files: [{ name: 'export.png', type: 'image/png', bytes: bytes('png export') }],
			sufficiency: 'supports'
		});
		expect(r.artifacts).toHaveLength(2);
		expect(r.artifacts.every((a) => a.eventId === x.eventId)).toBe(true);
		expect(
			listLinks(app, e.id)
				.filter((l) => l.evidenceItemId === item.id && r.artifacts.some((a) => a.id === l.artifactId))
				.map((l) => [l.status, l.sufficiency])
		).toEqual([
			['confirmed', 'supports'],
			['confirmed', 'supports']
		]);
		expect(listEvidence(app, e.id).find((y) => y.id === item.id)).toMatchObject({
			status: 'received',
			closedReason: null
		});
		// The finding on its requirement is named for another look.
		expect(r.findings.map((f) => f.id)).toEqual([unitCard(app, e.id, c.unitId).finding!.id]);
	});

	it('left to AI: stored with the event, nothing linked yet', async () => {
		const item = unitCards(app, e.id).find((x) => x.evidence.length)!.evidence[0]!;
		const before = listLinks(app, e.id).length;
		const r = await addItemEvidence(app, human, files, e.id, item.id, {
			files: [{ name: 'shot.png', type: 'image/png', bytes: bytes('png shot') }],
			sufficiency: 'ai'
		});
		expect(r.artifacts).toHaveLength(1);
		expect(listLinks(app, e.id)).toHaveLength(before);
	});
});

describe('evidence after fieldwork, from Conclusions (#206)', () => {
	it('saves a note at no event on the Post-audit review, made once and kept out of the plan and coverage', async () => {
		const [a, b] = unitCards(app, e.id);
		const r1 = await addFindingEvidence(app, human, files, e.id, a!.unitId, {
			note: 'Checked the intranet page: it lists the five role holders.',
			eventId: 'post_audit',
			noteKind: 'observation'
		});
		await addFindingEvidence(app, human, files, e.id, b!.unitId, {
			note: 'Phone call with the HR lead.',
			eventId: 'post_audit',
			noteKind: 'testimony'
		});
		const post = listEvents(app, e.id).filter((x) => x.postAudit);
		expect(post).toHaveLength(1);
		expect(post[0]).toMatchObject({ title: 'Post-audit review', status: 'held', date: null });
		const item = listEvidence(app, e.id).find((x) => x.id === r1.itemIds[0])!;
		expect(item).toMatchObject({ eventId: post[0]!.id, kind: 'observation', status: 'received' });
		// The note names the requirement, so the finding finds it.
		expect(unitCard(app, e.id, a!.unitId).notes.map((n) => n.text)).toContain(
			'Checked the intranet page: it lists the five role holders.'
		);
		expect(coverage(app, e.id).rows.some((r) => r.events.some((x) => x.id === post[0]!.id))).toBe(false);
		expect(JSON.stringify(buildAuditPlan(app, e.id))).not.toContain('Post-audit review');
	});

	it('saves a note seen at an event on that event', async () => {
		const c = unitCards(app, e.id)[0]!;
		const held = listEvents(app, e.id).find((x) => !x.proposed)!;
		const r = await addFindingEvidence(app, human, files, e.id, c.unitId, {
			note: 'The CISO showed the signed letters on screen.',
			eventId: held.id,
			noteKind: 'observation'
		});
		expect(listEvidence(app, e.id).find((x) => x.id === r.itemIds[0])!.eventId).toBe(held.id);
		expect(unitCard(app, e.id, c.unitId).notes.find((n) => n.text.startsWith('The CISO'))?.eventId).toBe(
			held.id
		);
		await expect(
			addFindingEvidence(app, human, files, e.id, c.unitId, { note: 'x', eventId: 'nope' })
		).rejects.toThrow(/Choose an event/);
	});

	it('records when a document was received, and the report names it only when the auditor says so', async () => {
		const c = unitCards(app, e.id).find((x) => x.evidence.length)!;
		const at = Date.UTC(2026, 11, 8, 15, 30);
		const r = await addFindingEvidence(app, human, files, e.id, c.unitId, {
			files: [
				{ name: 'appointment-letters.txt', type: 'text/plain', bytes: bytes('Letters for the five roles') }
			],
			itemIds: [c.evidence[0]!.id],
			receivedAt: at,
			reportLate: false,
			afterFieldwork: true
		});
		const doc = listArtifacts(app, e.id).find((a) => a.id === r.artifacts[0]!.id)!;
		expect(doc.receivedAt?.getTime()).toBe(at);
		expect(doc.reportLate).toBe(false);
		const late = /(after fieldwork was also considered|pēc lauka darba saņemtie pierādījumi): (.*)\./;
		expect(buildFindingsReport(app, e.id).markdown).not.toMatch(late);
		await addFindingEvidence(app, human, files, e.id, c.unitId, {
			documentIds: [doc.id],
			itemIds: [c.evidence[0]!.id],
			reportLate: true
		});
		const line = late.exec(buildFindingsReport(app, e.id).markdown)?.[2] ?? '';
		expect(line).toContain(doc.registerCode!);
		expect(line).toContain('2026-12-08');
	});

	it('one note for several requirements: one received item of all of them, on the Post-audit review', async () => {
		const [a, b] = unitCards(app, e.id);
		const r = await addUnitsEvidence(app, human, files, e.id, [a!.unitId, b!.unitId], {
			note: 'The HR pack covers both.'
		});
		const item = listEvidence(app, e.id).find((x) => x.id === r.itemId)!;
		expect(item.requirementIds).toEqual(expect.arrayContaining([a!.requirementId, b!.requirementId]));
		expect(item.status).toBe('received');
		expect(r.event.postAudit).toBe(true);
		await expect(addUnitsEvidence(app, human, files, e.id, [], { note: 'x' })).rejects.toThrow(/Select/);
	});

	it('AI redrafts an approved finding beside it; a person accepts it (approved again) or rejects it', async () => {
		const c = unitCards(app, e.id).find((x) => x.evidence.length && !x.suspectedIssues.length)!;
		const scale = findingScaleOf(app, e.id);
		const na = scale.find((v) => v.code === 'na')!;
		const conform = scale.find((v) => v.code === 'c')!;
		const f = approveFinding(
			app,
			human,
			e.id,
			saveDraft(app, human, e.id, c.unitId, { findingValueId: na.id }).id
		);
		const bot = { userId: human.userId, agent: 'Claude', channel: 'ai' as const };
		proposeFinding(app, bot as Actor, e.id, c.unitId, {
			findingValueId: conform.id,
			rationale: 'The signed letters show it.',
			evidenceItemIds: [c.evidence[0]!.id]
		});
		let now = unitCard(app, e.id, c.unitId).finding!;
		expect(now).toMatchObject({ status: 'approved', rationale: f.rationale });
		expect(now.value?.code).toBe('na');
		expect(now.proposedRevision).toMatchObject({
			findingValueId: conform.id,
			rationale: 'The signed letters show it.'
		});
		const row = requirementsToReport(app, e.id).find((x) => x.unitId === c.unitId)!;
		expect(row.kinds).toContain('redraft');
		expect(row.revision?.proposed.value?.code).toBe('c');
		// Approval stays in the app: not through MCP.
		expect(() =>
			acceptRevision(app, { userId: human.userId, channel: 'mcp' } as Actor, e.id, now.id)
		).toThrow(ForbiddenError);
		rejectRevision(app, human, e.id, now.id);
		expect(unitCard(app, e.id, c.unitId).finding!.proposedRevision).toBeNull();
		proposeFinding(app, bot as Actor, e.id, c.unitId, { findingValueId: conform.id, rationale: 'Again.' });
		now = acceptRevision(app, human, e.id, now.id, { rationale: 'Edited by the auditor.' });
		expect(now).toMatchObject({
			status: 'approved',
			rationale: 'Edited by the auditor.',
			proposedRevision: null
		});
		expect(now.value?.code).toBe('c');

		// The auditor's own conclusion wins over AI's (#208): another value, rationale and statement.
		const obs = scale.find((v) => !['na', 'c'].includes(v.code) && !v.isNonconformity)!;
		proposeFinding(app, bot as Actor, e.id, c.unitId, { findingValueId: na.id, rationale: 'Still missing.' });
		now = acceptRevision(app, human, e.id, now.id, {
			findingValueId: obs.id,
			rationale: 'This audit is itself the internal audit held.',
			statement: 'The internal audit was held (OBV-01).'
		});
		expect(now).toMatchObject({ status: 'approved', statement: 'The internal audit was held (OBV-01).' });
		expect(now.value?.code).toBe(obs.code);
		proposeFinding(app, bot as Actor, e.id, c.unitId, { findingValueId: na.id, rationale: 'x' });
		expect(() => acceptRevision(app, human, e.id, now.id, { findingValueId: 'nope' })).toThrow(/scale/);
	});

	it('a document already received needs no choice of planned evidence, and keeps the date it was received', async () => {
		const c = unitCards(app, e.id).find((x) => x.evidence.length)!;
		const first = Date.UTC(2026, 10, 20, 9, 0);
		const r = await addFindingEvidence(app, human, files, e.id, c.unitId, {
			files: [{ name: 'audit-procedure.txt', type: 'text/plain', bytes: bytes('Internal audit procedure') }],
			itemIds: [c.evidence[0]!.id],
			receivedAt: first,
			afterFieldwork: true
		});
		const doc = r.artifacts[0]!;
		const again = await addFindingEvidence(app, human, files, e.id, c.unitId, {
			documentIds: [doc.id],
			receivedAt: Date.UTC(2026, 11, 9, 23, 37),
			reportLate: true,
			afterFieldwork: true
		});
		const item = listEvidence(app, e.id).find((x) => x.id === again.itemIds[0])!;
		expect(item.text).toContain(doc.registerCode ?? doc.displayName);
		const kept = listArtifacts(app, e.id).find((a) => a.id === doc.id)!;
		expect(kept.receivedAt?.getTime()).toBe(first);
		expect(kept.reportLate).toBe(true);
	});
});
