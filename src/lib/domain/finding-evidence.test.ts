import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppDatabase } from '#lib/db/client.ts';
import { createTestDatabase } from '#lib/db/test-db.ts';
import { listArtifacts } from './artifacts';
import { findingScaleOf, type Engagement } from './engagements';
import { listLinks } from './execution';
import { addFindingEvidence, addItemEvidence } from './finding-evidence';
import { ForbiddenError } from './errors';
import { approveFinding, saveDraft, unitCard, unitCards } from './findings';
import { listEvents, listEvidence, updateEvidence } from './planning';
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

	it('refuses nothing to add, an approved finding, and a missing choice when the unit has planned evidence', async () => {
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
		await expect(
			addFindingEvidence(app, human, files, e.id, c.unitId, { note: 'x', itemIds: [c.evidence[0]!.id] })
		).rejects.toThrow(/approved and locked/);
		expect(listArtifacts(app, e.id).some((a) => a.displayName.startsWith("Auditor's note"))).toBe(false);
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
