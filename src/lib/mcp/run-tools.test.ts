import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppDatabase } from '#lib/db/client.ts';
import { createTestDatabase } from '#lib/db/test-db.ts';
import { createPersonalToken, resolvePersonalToken } from '#lib/domain/auth.ts';
import { listArtifacts, uploadArtifacts } from '#lib/domain/artifacts.ts';
import type { Engagement } from '#lib/domain/engagements.ts';
import { addNote, listLinks } from '#lib/domain/execution.ts';
import { listFindings } from '#lib/domain/findings.ts';
import { listEvents, listEvidence } from '#lib/domain/planning.ts';
import { seedTestData } from '#lib/domain/seed.ts';
import { createMcpServer } from './server';

let app: AppDatabase;
let client: Client;
let e: Engagement;
let dir: string;
let humanId: string;
const previous = process.env.DATA_DIR;

async function call(name: string, args: Record<string, unknown> = {}) {
	const res = (await client.callTool({ name, arguments: args })) as {
		isError?: boolean;
		content: { text: string }[];
	};
	const text = res.content[0]?.text ?? '';
	return { isError: !!res.isError, text, data: res.isError ? null : JSON.parse(text) };
}

beforeEach(async () => {
	dir = mkdtempSync(path.join(tmpdir(), 'mcpa-run-mcp-'));
	process.env.DATA_DIR = dir;
	app = createTestDatabase();
	const seeded = await seedTestData(app, { TEST_SEED_ENABLED: 'true', DATA_DIR: dir });
	e = seeded.engagement;
	humanId = seeded.users[0]!.id;
	const { token } = createPersonalToken(app, { userId: seeded.users[0]!.id, channel: 'ui' }, 'Claude');
	const server = createMcpServer(app, resolvePersonalToken(app, token)!.user);
	const [c, s] = InMemoryTransport.createLinkedPair();
	await server.connect(s);
	client = new Client({ name: 't', version: '1' });
	await client.connect(c);
});
afterEach(async () => {
	await client.close();
	app.close();
	rmSync(dir, { recursive: true, force: true });
	process.env.DATA_DIR = previous;
});

describe('the tools that were missing (#252)', () => {
	it('edits, closes, reopens and removes notes within the rules, and withdraws a proposed link only', async () => {
		const ev = listEvents(app, e.id)[0]!;
		const status = (await call('get_event_status', { engagement_id: e.id, event_id: ev.id })).data;
		const leavers = status.evidence.find((x: { text: string }) => x.text.startsWith('Leaver'));
		const written = (
			await call('upsert_notes', {
				engagement_id: e.id,
				event_id: ev.id,
				notes: [
					{
						type: 'promise',
						text: 'Head of IT sends the leaver list',
						mentions: [{ type: 'evidence_item', id: leavers.id, label: leavers.text }]
					},
					{ type: 'issue', text: 'Leavers may keep access' }
				]
			})
		).data.notes as { id: string }[];
		const [promise, issue] = written;
		const edited = await call('update_notes', {
			engagement_id: e.id,
			changes: [{ note_id: issue!.id, action: 'edit', text: 'Leavers may keep access for 30 days' }]
		});
		expect(edited.data.notes[0]).toMatchObject({
			type: 'issue',
			text: 'Leavers may keep access for 30 days'
		});
		// A false positive is the auditor's decision; a promise may be closed.
		const fp = await call('update_notes', {
			engagement_id: e.id,
			changes: [{ note_id: issue!.id, action: 'close', resolution: 'false_positive' }]
		});
		expect(fp.isError).toBe(true);
		const kept = await call('update_notes', {
			engagement_id: e.id,
			changes: [{ note_id: promise!.id, action: 'close', resolution: 'fulfilled' }]
		});
		expect(kept.data.notes[0]).toMatchObject({ resolution: 'fulfilled' });
		await call('update_notes', {
			engagement_id: e.id,
			changes: [{ note_id: promise!.id, action: 'reopen' }]
		});
		// AI removes its own note, never a person's.
		const person = addNote(app, { userId: humanId, channel: 'ui' }, e.id, ev.id, { text: 'Seen on site' });
		expect(
			(
				await call('update_notes', {
					engagement_id: e.id,
					changes: [{ note_id: person.note.id, action: 'remove' }]
				})
			).isError
		).toBe(true);
		expect(
			(
				await call('update_notes', {
					engagement_id: e.id,
					changes: [{ note_id: issue!.id, action: 'remove' }]
				})
			).data
		).toEqual({ notes: [{ id: issue!.id, removed: true }] });

		// A proposed link is withdrawn; a confirmed one is not.
		const doc = listArtifacts(app, e.id)[0]!;
		const link = await call('link_evidence', {
			engagement_id: e.id,
			links: [{ artifact_id: doc.id, evidence_item_id: leavers.id, sufficiency: 'partial' }]
		});
		const linkId = link.data.links[0].id;
		expect((await call('withdraw_evidence_link', { engagement_id: e.id, link_ids: [linkId] })).data).toEqual({
			removed: [linkId]
		});
		expect(listLinks(app, e.id).some((l) => l.id === linkId)).toBe(false);
	});

	it('reads the team, sets criticality, keeps the pin, and lists carry-over candidates', async () => {
		const overview = (await call('get_engagement_overview', { engagement_id: e.id })).data;
		expect(overview.team.length).toBeGreaterThan(0);
		expect(overview.team[0]).toHaveProperty('role');
		const req = overview.requirements?.[0]?.ref ?? overview.selected?.[0]?.ref;
		const set = await call('set_requirement_criticality', {
			engagement_id: e.id,
			items: [{ requirement: req, criticality: 'high' }]
		});
		expect(set.data.requirements[0]).toMatchObject({ criticality: 'high', from: 'override' });
		const cleared = await call('set_requirement_criticality', {
			engagement_id: e.id,
			items: [{ requirement: req, criticality: null }]
		});
		expect(cleared.data.requirements[0].from).not.toBe('override');
		const pin = await call('upgrade_requirement_version', { engagement_id: e.id, requirements: [req] });
		expect(pin.isError).toBe(false);
		expect(pin.data.requirements[0].pinned_version).toBeGreaterThan(0);
		const carry = await call('list_carry_over_candidates', { engagement_id: e.id });
		expect(carry.data).toMatchObject({ carry_over_on: expect.any(Boolean), candidates: expect.any(Array) });
	});
});

describe('execution tools (#60)', () => {
	it('writes notes from a transcript with effects, and proposes evidence links', async () => {
		const ev = listEvents(app, e.id)[0]!;
		const status = (await call('get_event_status', { engagement_id: e.id, event_id: ev.id })).data;
		const leavers = status.evidence.find((x: { text: string }) => x.text.startsWith('Leaver'));
		const head = (await call('get_engagement_overview', { engagement_id: e.id })).data.people.find(
			(p: { role: string }) => p.role === 'Head of IT'
		);
		const notes = await call('upsert_notes', {
			engagement_id: e.id,
			event_id: ev.id,
			notes: [
				{
					text: 'Leavers are disabled by the service desk (from transcript, 04:10)',
					at: '2026-11-17T10:04:10Z'
				},
				{
					type: 'promise',
					text: 'Inferred promise: Head of IT sends the leaver list',
					due: '2026-11-20',
					mentions: [
						{ type: 'person', id: head.id, label: 'Head of IT' },
						{ type: 'evidence_item', id: leavers.id, label: leavers.text }
					]
				},
				{
					type: 'note',
					text: 'They follow a supplier register',
					mentions: [{ type: 'artifact', id: '', label: 'Supplier register' }]
				}
			]
		});
		expect(notes.data.notes.map((n: { effects: string[] }) => n.effects.length)).toEqual([0, 1, 1]);
		expect(listEvidence(app, e.id).find((x) => x.id === leavers.id)).toMatchObject({
			status: 'promised',
			promisedDue: '2026-11-20'
		});
		expect(
			listArtifacts(app, e.id).some((a) => a.displayName === 'Supplier register' && a.state === 'mentioned')
		).toBe(true);

		const t = (
			await call('register_artifact', {
				engagement_id: e.id,
				title: 'Transcript',
				text: 'leaver list shown',
				kind: 'transcript'
			})
		).data;
		const link = await call('link_evidence', {
			engagement_id: e.id,
			links: [{ artifact_id: t.id, evidence_item_id: leavers.id, sufficiency: 'supports', locator: '04:10' }]
		});
		expect(link.data.links[0]).toMatchObject({ status: 'proposed', created: true });
		expect(
			(
				await call('link_evidence', {
					engagement_id: e.id,
					links: [{ artifact_id: t.id, evidence_item_id: leavers.id, sufficiency: 'supports' }]
				})
			).data.links[0].created
		).toBe(false);
		expect(listLinks(app, e.id)[0]!.status).toBe('proposed');
		expect(listEvidence(app, e.id).find((x) => x.id === leavers.id)!.status).toBe('promised');

		const report = (await call('render_post_event_report', { engagement_id: e.id, event_id: ev.id })).data
			.markdown;
		expect(report).toContain('Pārskats pēc tikšanās');
		expect(report).not.toContain('Inferred');
	});
});

describe('conclusion tools (#60)', () => {
	it('lists and reads units, proposes findings within the rules, renders the report; never approves', async () => {
		const units = (await call('list_assessment_units', { engagement_id: e.id })).data;
		expect(units.units).toHaveLength(8);
		expect(units.finding_scale.map((v: { code: string }) => v.code)).toEqual([
			'na',
			'c',
			'cp',
			'cn',
			'ofi',
			'obs',
			'minor',
			'major'
		]);
		const u = units.units.find(
			(x: { ref: string; scope: string }) => x.ref === 'nis2:Art. 21(2)(i)' && x.scope === 'Head office'
		);
		const card = (await call('get_assessment_unit', { engagement_id: e.id, unit_id: u.id })).data;
		expect(card.requirement.text).toContain('access control');
		expect(card.evidence).toHaveLength(2);

		const nc = await call('propose_finding', {
			engagement_id: e.id,
			unit_id: u.id,
			value: 'major',
			rationale: 'Leaver list missing'
		});
		expect(nc.text).toContain('no reasonable assurance');
		const na = await call('propose_finding', {
			engagement_id: e.id,
			unit_id: u.id,
			value: 'na',
			rationale: 'Leaver list not received.',
			confidence: 'high'
		});
		expect(na.data).toMatchObject({ status: 'proposed', value: 'na' });
		expect(listFindings(app, e.id)[0]).toMatchObject({ status: 'proposed' });
		expect(
			(await call('propose_finding', { engagement_id: e.id, unit_id: u.id, value: 'zz', rationale: 'x' }))
				.text
		).toContain('No finding value');

		const md = (await call('render_findings_report', { engagement_id: e.id, include_drafts: true })).data;
		expect(md).toMatchObject({ approved: 0, units: 8 });
		const pdf = (await call('render_findings_report', { engagement_id: e.id, format: 'pdf' })).data;
		expect(pdf.filename).toMatch(/^findings-report-/);

		const { tools } = await client.listTools();
		expect(tools.map((t) => t.name).filter((n) => /approve|confirm|accept/.test(n))).toEqual([]);
	});
});

describe('report basis and limitations (#162)', () => {
	it('sets what the report states, proposes limitations and names them on a Not verified finding', async () => {
		const basis = await call('set_report_basis', {
			engagement_id: e.id,
			objective: 'Annual NIS2 compliance review for the board',
			classification: 'Confidential'
		});
		// AI writes are proposals for the lead auditor to accept (#230).
		expect(basis.data.report_basis).toMatchObject({
			objective: null,
			proposedObjective: 'Annual NIS2 compliance review for the board',
			classification: null,
			proposedClassification: 'Confidential',
			exclusions: null
		});
		const lim = await call('upsert_limitations', {
			engagement_id: e.id,
			limitations: [{ text: 'Backup restore not tested on site', reason: 'No test window during fieldwork' }]
		});
		expect(lim.data.limitations).toEqual([
			expect.objectContaining({ ref: 'L-1', text: 'Backup restore not tested on site', proposed: true })
		]);
		const units = (await call('list_assessment_units', { engagement_id: e.id })).data.units;
		const f = await call('propose_finding', {
			engagement_id: e.id,
			unit_id: units[0].id,
			value: 'na',
			rationale: 'Restore not tested',
			limitations: ['L-1']
		});
		expect(f.isError).toBe(false);
		const overview = (await call('get_engagement_overview', { engagement_id: e.id })).data;
		expect(overview.engagement.report_basis.proposedClassification).toBe('Confidential');
		expect(overview.limitations).toEqual([expect.objectContaining({ ref: 'L-1', proposed: true })]);
		const changed = await call('upsert_limitations', {
			engagement_id: e.id,
			limitations: [{ ref: 'L-1', text: 'Backup restore not tested', reason: 'No test window' }]
		});
		expect(changed.data.limitations[0]).toMatchObject({ ref: 'L-1', text: 'Backup restore not tested' });
		// The unit names its limitations by L code and text, not by id (#210).
		const card = (await call('get_assessment_unit', { engagement_id: e.id, unit_id: units[0].id })).data;
		expect(card.finding.limitations).toEqual([{ ref: 'L-1', text: 'Backup restore not tested' }]);
		expect(card.finding).not.toHaveProperty('limitation_ids');
		expect(card.engagement_limitations).toEqual([
			expect.objectContaining({ ref: 'L-1', text: 'Backup restore not tested' })
		]);
		expect(
			(
				await call('propose_finding', {
					engagement_id: e.id,
					unit_id: units[1].id,
					value: 'na',
					rationale: 'x',
					limitations: ['L-9']
				})
			).text
		).toContain('No limitation L-9');
	});
});

describe('findings as statements with IDs and priority (#163)', () => {
	it('proposes a finding with its statement, recommendation and priority, and reads them back with its F-code', async () => {
		const units = (await call('list_assessment_units', { engagement_id: e.id })).data.units;
		const res = await call('propose_finding', {
			engagement_id: e.id,
			unit_id: units[0].id,
			value: 'obs',
			rationale: 'Reviews are planned but not recorded.',
			statement: 'No access review record exists for 2026.',
			recommendation: 'Keep a record of each review.',
			priority: 'medium'
		});
		expect(res.data).toMatchObject({ ref: 'F-01', value: 'obs', priority: 'medium', status: 'proposed' });
		const card = (await call('get_assessment_unit', { engagement_id: e.id, unit_id: units[0].id })).data;
		expect(card.finding).toMatchObject({
			ref: 'F-01',
			statement: 'No access review record exists for 2026.',
			recommendation: 'Keep a record of each review.',
			priority: 'medium'
		});
		const docs = (await call('list_artifacts', { engagement_id: e.id })).data.artifacts;
		expect(
			docs.every(
				(d: { evidence_id: string | null }) =>
					d.evidence_id === null || /^(DOC|SYS)-\d\d$/.test(d.evidence_id)
			)
		).toBe(true);
	});
});

describe('assessment units in pages (#168)', () => {
	it('lists only the units without a finding, a page at a time', async () => {
		const first = (await call('list_assessment_units', { engagement_id: e.id, limit: 3 })).data;
		expect(first).toMatchObject({ total: 8, next_offset: 3 });
		expect(first.units).toHaveLength(3);
		const last = (await call('list_assessment_units', { engagement_id: e.id, offset: 6, limit: 3 })).data;
		expect(last).toMatchObject({ total: 8, next_offset: null });
		expect(last.units).toHaveLength(2);

		await call('propose_finding', {
			engagement_id: e.id,
			unit_id: first.units[0].id,
			value: 'na',
			rationale: 'Not received'
		});
		const open = (await call('list_assessment_units', { engagement_id: e.id, without_finding: true })).data;
		expect(open.total).toBe(7);
		expect(open.units.map((u: { id: string }) => u.id)).not.toContain(first.units[0].id);
	});
});

describe('images as evidence (#119)', () => {
	it('the assistant looks at an image and records what it shows, as its text', async () => {
		const human = {
			userId: (await import('#lib/domain/users.ts')).listUsers(app)[0]!.id,
			channel: 'ui' as const
		};
		const [r] = await uploadArtifacts(app, human, path.join(dir, 'files'), e.id, [
			{ name: 'SCR-1.png', type: 'image/png', bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2]) }
		]);
		const id = r!.artifact!.id;
		expect((await call('get_artifact_text', { engagement_id: e.id, artifact_id: id })).text).toContain(
			'get_artifact_image'
		);
		const seen = (await client.callTool({
			name: 'get_artifact_image',
			arguments: { engagement_id: e.id, artifact_id: id }
		})) as { content: { type: string; text?: string; data?: string; mimeType?: string }[] };
		expect(JSON.parse(seen.content[0]!.text!)).toMatchObject({ id, described: false });
		expect(seen.content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' });
		expect(Buffer.from(seen.content[1]!.data!, 'base64')).toEqual(
			Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2])
		);

		const d = await call('describe_image', {
			engagement_id: e.id,
			artifact_id: id,
			description: 'Screenshot of BitLocker settings: encryption on, XTS-AES 256.'
		});
		expect(d.data).toMatchObject({ id, text: 'extracted' });
		const page = (await call('get_artifact_text', { engagement_id: e.id, artifact_id: id })).data;
		expect(page.text).toContain('Image described by Claude on behalf of');
		expect(page.text).toContain('XTS-AES 256');
		// Not an image: refused.
		const doc = listArtifacts(app, e.id).find((a) => !a.mimeType?.startsWith('image/'))!;
		expect(
			(await call('describe_image', { engagement_id: e.id, artifact_id: doc.id, description: 'x' })).text
		).toContain('is not an image');
	});
});
