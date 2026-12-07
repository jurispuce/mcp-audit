import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppDatabase } from '#lib/db/client.ts';
import { createTestDatabase } from '#lib/db/test-db.ts';
import { listArtifacts, uploadArtifacts } from './artifacts';
import { findingScaleOf, type Engagement } from './engagements';
import { listFindings, proposeFinding, saveDraft, suggestedPriority, unitCards } from './findings';
import { addEvent, listEvents, updateEvent } from './planning';
import { artifactPrefix, eventPrefix } from './register-codes';
import { seedTestData } from './seed';
import type { Actor } from './write';

let app: AppDatabase;
let dir: string;
let e: Engagement;
let human: Actor;
const previous = process.env.DATA_DIR;

beforeEach(async () => {
	dir = mkdtempSync(path.join(tmpdir(), 'mcpa-codes-'));
	process.env.DATA_DIR = dir;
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

const bytes = (t: string) => new TextEncoder().encode(t);
const codes = (sql: string) =>
	Object.fromEntries(
		(app.sqlite.prepare(sql).all(e.id) as { id: string; c: string | null }[]).map((r) => [r.id, r.c])
	);

describe('evidence register IDs and finding IDs (#163)', () => {
	it('tells a document from a system record, and which events are evidence of their own', () => {
		expect(artifactPrefix({ filename: 'policy.pdf', mime_type: 'application/pdf' })).toBe('DOC');
		expect(artifactPrefix({ filename: 'SCR-1.png', mime_type: 'image/png' })).toBe('SYS');
		expect(artifactPrefix({ filename: 'assets.csv', mime_type: 'text/csv' })).toBe('SYS');
		expect(artifactPrefix({ filename: 'x.docx', kind: 'record' })).toBe('SYS');
		expect(artifactPrefix({ kind: 'generated_report' })).toBeNull();
		expect(
			['interview', 'site_visit', 'walkthrough', 'technical_test', 'opening_meeting'].map(eventPrefix)
		).toEqual(['ITV', 'OBV', 'OBV', 'SYS', null]);
	});

	it('numbers each register per engagement as things come, SYS across documents and tests, never twice', async () => {
		const before = listArtifacts(app, e.id).length;
		const up = await uploadArtifacts(app, human, path.join(dir, 'files'), e.id, [
			{ name: 'Backup policy.pdf', type: 'application/pdf', bytes: bytes('%PDF-1.4 backup') },
			{ name: 'SCR-1.png', type: 'image/png', bytes: bytes('png') }
		]);
		const [doc, shot] = up.map((u) => u.artifact!);
		expect(doc!.registerCode).toMatch(/^DOC-\d\d$/);
		expect(shot!.registerCode).toMatch(/^SYS-\d\d$/);
		expect(before).toBeGreaterThanOrEqual(0);

		const test = addEvent(app, human, e.id, { title: 'Restore test', format: 'technical_test' });
		const sysNumbers = [shot!.registerCode!, test.registerCode!].map((c) => Number(c.slice(4)));
		expect(sysNumbers[1]).toBe(sysNumbers[0]! + 1);
		const meeting = addEvent(app, human, e.id, { title: 'Opening', format: 'opening_meeting' });
		expect(meeting.registerCode).toBeNull();
		// Made an interview later: it gets its ID then, and keeps it when the format changes again.
		const itv = updateEvent(app, human, e.id, meeting.id, meeting.version, {
			title: 'Opening',
			format: 'interview'
		});
		expect(itv.registerCode).toMatch(/^ITV-\d\d$/);
		const back = updateEvent(app, human, e.id, itv.id, itv.version, { title: 'Opening', format: 'other' });
		expect(back.registerCode).toBe(itv.registerCode);
	});

	it('gives findings F-01, F-02, … and proposes a priority from the finding and the criticality', () => {
		const [a, b] = unitCards(app, e.id).map((c) => c.unitId) as [string, string];
		const value = (code: string) => findingScaleOf(app, e.id).find((v) => v.code === code)!.id;
		const ai = { userId: human.userId, agent: 'Claude', channel: 'mcp' as const };
		const p = proposeFinding(app, ai, e.id, a, {
			findingValueId: value('obs'),
			rationale: 'Reviews not recorded',
			statement: 'No review record exists for 2026 (DOC-01).',
			recommendation: 'Record each review.',
			priority: 'medium'
		});
		expect(p).toMatchObject({
			refCode: 'F-01',
			statement: 'No review record exists for 2026 (DOC-01).',
			priority: 'medium'
		});
		const d = saveDraft(app, human, e.id, b, { findingValueId: value('na'), rationale: 'Missing' });
		expect(d.refCode).toBe('F-02');
		expect(() => saveDraft(app, human, e.id, b, { priority: 'urgent' })).toThrow(
			/Priority is high, medium or low/
		);
		expect(suggestedPriority('major', 'low')).toBe('high');
		expect(suggestedPriority('obs', 'high')).toBe('high');
		expect(suggestedPriority('ofi', 'low')).toBe('low');
		expect(suggestedPriority('minor', 'medium')).toBe('medium');
		expect(suggestedPriority('c', 'high')).toBeNull();
		expect(suggestedPriority('na', 'high')).toBeNull();
		expect(
			listFindings(app, e.id)
				.map((f) => f.refCode)
				.sort()
		).toEqual(['F-01', 'F-02']);
	});

	it('the migration gives existing evidence and findings the IDs creation would have given (#163)', async () => {
		await uploadArtifacts(app, human, path.join(dir, 'files'), e.id, [
			{ name: 'a.pdf', type: 'application/pdf', bytes: bytes('%PDF a') },
			{ name: 'b.png', type: 'image/png', bytes: bytes('png b') }
		]);
		addEvent(app, human, e.id, { title: 'Server room', format: 'site_visit' });
		const value = findingScaleOf(app, e.id).find((v) => v.code === 'na')!.id;
		for (const u of unitCards(app, e.id).slice(0, 2))
			saveDraft(app, human, e.id, u.unitId, { findingValueId: value });
		const qa = 'SELECT id, register_code AS c FROM artifact WHERE engagement_id = ?';
		const qe = 'SELECT id, register_code AS c FROM event WHERE engagement_id = ?';
		const qf = 'SELECT id, ref_code AS c FROM finding WHERE engagement_id = ?';
		const given = { a: codes(qa), e: codes(qe), f: codes(qf) };
		expect(listEvents(app, e.id).some((x) => x.registerCode?.startsWith('OBV-'))).toBe(true);

		app.sqlite.exec(
			'UPDATE artifact SET register_code = NULL; UPDATE event SET register_code = NULL; UPDATE finding SET ref_code = NULL;'
		);
		const sql = readFileSync(
			path.resolve(import.meta.dirname, '../../../drizzle/0038_evidence_ids.sql'),
			'utf8'
		);
		const backfill = sql.slice(sql.indexOf('-- Existing evidence gets'));
		app.sqlite.exec(backfill.replaceAll('--> statement-breakpoint', ''));
		const after = { a: codes(qa), e: codes(qe), f: codes(qf) };
		// The same IDs, each item in the same register; items made in the same millisecond may swap numbers.
		const sorted = (m: Record<string, string | null>) => Object.values(m).sort();
		const prefixes = (m: Record<string, string | null>) =>
			Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v?.split('-')[0] ?? null]));
		for (const k of ['a', 'e', 'f'] as const) {
			expect(sorted(after[k])).toEqual(sorted(given[k]));
			expect(prefixes(after[k])).toEqual(prefixes(given[k]));
		}
	});
});
