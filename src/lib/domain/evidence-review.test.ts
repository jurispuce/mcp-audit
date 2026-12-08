import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppDatabase } from '#lib/db/client.ts';
import { createTestDatabase } from '#lib/db/test-db.ts';
import { uploadArtifacts } from './artifacts';
import './entities';
import { createEngagement, findingScaleOf, type Engagement } from './engagements';
import { closeEvidence } from './evidence-closure';
import { listFindings, saveDraft, unitCards } from './findings';
import { engagementOverview } from './overview';
import { ForbiddenError, NotFoundError, ValidationError } from './errors';
import {
	acceptEventProposals,
	addEvidenceAndLink,
	evidenceRegister,
	acceptRewrite,
	linkToMany,
	markNotNeeded,
	notNeededPreviews,
	proposeRewrite,
	rejectRewrite
} from './evidence-review';
import {
	addEvidenceLink,
	addNote,
	editLink,
	confirmLink,
	inbox,
	listLinks,
	listNotes,
	evidenceLinks,
	mentionOptions,
	resolveMention
} from './execution';
import { addInternal, whereWritten } from './internal';
import { getItemHistory } from './items';
import { listProposals, reviewProposalItems } from './proposals';
import { findRequirement, getSourceByCode } from './library';
import { importBuiltInSource } from './library-import';
import {
	addEvent,
	addEvidence,
	listEvidence,
	removeEvent,
	removeEvidence,
	resolveEvidence,
	testsLine,
	updateEvidence,
	type PlanEvent
} from './planning';
import { selectRequirements } from './selection';
import { createFirstAdmin } from './users';
import type { Actor } from './write';

let app: AppDatabase;
let human: Actor;
let ai: Actor;
let e: Engagement;
let ev: PlanEvent;
let files: string;
const req = (p: string) => findRequirement(app, getSourceByCode(app, 'nis2')!.id, `Art. 21(2)(${p})`)!.id;

beforeEach(async () => {
	app = createTestDatabase();
	const a = await createFirstAdmin(app, {
		name: 'Juris',
		email: 'juris@example.test',
		password: 'correct horse battery'
	});
	human = { userId: a.id, channel: 'ui' };
	ai = { userId: a.id, agent: 'Claude', channel: 'mcp' };
	importBuiltInSource(
		app,
		human,
		'nis2-art21.yaml',
		path.resolve(import.meta.dirname, '../../../seed/library')
	);
	e = createEngagement(app, human, {
		name: 'NIS 2 audit',
		auditeeName: 'Baltic Freight SIA',
		startDate: '2026-11-16'
	});
	selectRequirements(app, human, e.id, [req('b'), req('i')]);
	ev = addEvent(app, human, e.id, { title: 'Management interview', requirement_ids: [req('b'), req('i')] });
	files = mkdtempSync(path.join(tmpdir(), 'mcpa-review-'));
});
afterEach(() => {
	app.close();
	rmSync(files, { recursive: true, force: true });
});

const gapList = () =>
	addEvidence(app, human, e.id, ev.id, {
		text: 'Gap list of requirements with no documented rule, to raise in the interview',
		requirement_ids: [req('b'), req('i')]
	});
async function upload(name: string) {
	const [r] = await uploadArtifacts(
		app,
		human,
		files,
		e.id,
		[{ name, type: 'text/plain', bytes: new TextEncoder().encode(`${name} text`) }],
		{ eventId: ev.id }
	);
	return r!.artifact!;
}
const item = (id: string) => listEvidence(app, e.id).find((x) => x.id === id);

describe('not needed (#121)', () => {
	it('says what goes with the item: its links and the requirements left without planned evidence', async () => {
		const gap = gapList();
		addEvidence(app, human, e.id, ev.id, { text: 'Incident log', requirement_ids: [req('b')] });
		addEvidenceLink(app, human, e.id, { artifactId: (await upload('soa.txt')).id, evidenceItemId: gap.id });
		const p = notNeededPreviews(app, e.id, ev.id)[gap.id]!;
		expect(p.links).toBe(1);
		expect(p.uncovered).toEqual([gap.requirementRefs[1]]);
	});

	it('removes the item with its links, keeps the reason, and adds a note that mentions its requirements', async () => {
		const gap = gapList();
		const doc = await upload('soa.txt');
		const link = addEvidenceLink(app, human, e.id, { artifactId: doc.id, evidenceItemId: gap.id });
		confirmLink(app, human, e.id, link.id);
		expect(inbox(app, e.id).map((a) => a.id)).not.toContain(doc.id);

		const r = markNotNeeded(app, human, e.id, gap.id, {
			reason: 'A question for the auditor, not evidence',
			note: 'Raise the gap list'
		});
		expect(r.linksRemoved).toBe(1);
		expect(item(gap.id)).toBeUndefined();
		expect(listLinks(app, e.id)).toEqual([]);
		// The document is unlinked again, so it waits in the inbox.
		expect(inbox(app, e.id).map((a) => a.id)).toContain(doc.id);
		expect(getItemHistory(app, 'evidence_item', gap.id)[0]).toMatchObject({
			note: 'Not needed: A question for the auditor, not evidence'
		});
		const [note] = listNotes(app, e.id, { eventId: ev.id });
		expect(note).toMatchObject({ text: 'Raise the gap list' });
		expect(note!.mentions.map((m) => m.id)).toEqual([req('b'), req('i')]);
	});

	it('adds no note unless asked, and is for people only', () => {
		const gap = gapList();
		expect(() => markNotNeeded(app, ai, e.id, gap.id)).toThrow(ForbiddenError);
		expect(markNotNeeded(app, human, e.id, gap.id)).toMatchObject({ linksRemoved: 0, note: null });
		expect(listNotes(app, e.id)).toEqual([]);
	});

	it('removing planned evidence or its event on Plan, Events removes its links too', async () => {
		const a = gapList();
		const b = addEvidence(app, human, e.id, ev.id, { text: 'Incident log', requirement_ids: [req('b')] });
		const doc = await upload('log.txt');
		addEvidenceLink(app, human, e.id, { artifactId: doc.id, evidenceItemId: a.id });
		addEvidenceLink(app, human, e.id, { artifactId: doc.id, evidenceItemId: b.id });
		expect(removeEvidence(app, human, e.id, a.id)).toEqual({ linksRemoved: 1 });
		expect(listLinks(app, e.id).map((l) => l.evidenceItemId)).toEqual([b.id]);
		removeEvent(app, human, e.id, ev.id);
		expect(listLinks(app, e.id)).toEqual([]);
	});
});

describe('clarify with AI (#121)', () => {
	it('stores a rewrite as a proposal: the accepted item stays accepted and unchanged until a person accepts', () => {
		const gap = gapList();
		const int = addInternal(app, human, e.id, {
			title: 'Incidents are logged',
			implements: [{ requirementId: req('b'), coverage: 'full' }]
		});
		const x = proposeRewrite(app, ai, e.id, gap.id, {
			action: 'rewrite',
			explanation:
				'Ask the CISO for the incident log of the last 12 months; good evidence names dates and owners.',
			text: 'Incident log for the last 12 months',
			kind: 'record',
			requirements: [req('b')],
			internal_requirements: [int.refCode]
		});
		expect(x.proposed).toBe(false);
		expect(x.text).toBe(gap.text);
		expect(x.rewrite).toMatchObject({
			action: 'rewrite',
			text: 'Incident log for the last 12 months',
			requirement_ids: [req('b')],
			internal_ids: [int.id]
		});
		const [v] = getItemHistory(app, 'evidence_item', gap.id);
		expect(v).toMatchObject({ authorAgent: 'Claude', note: 'Rewrite proposed' });

		expect(() => acceptRewrite(app, ai, e.id, gap.id)).toThrow(ForbiddenError);
		const { item: after } = acceptRewrite(app, human, e.id, gap.id);
		expect(after).toMatchObject({
			text: 'Incident log for the last 12 months',
			kind: 'record',
			requirementIds: [req('b')],
			internalIds: [int.id],
			rewrite: null,
			proposed: false
		});
	});

	it('refuses an empty explanation, a rewrite that changes nothing, and unselected requirements', () => {
		const gap = gapList();
		expect(() => proposeRewrite(app, ai, e.id, gap.id, { action: 'rewrite', explanation: ' ' })).toThrow(
			ValidationError
		);
		expect(() =>
			proposeRewrite(app, ai, e.id, gap.id, { action: 'rewrite', explanation: 'Why', text: gap.text })
		).toThrow(/changes nothing/);
		expect(() =>
			proposeRewrite(app, ai, e.id, gap.id, {
				action: 'rewrite',
				explanation: 'Why',
				requirements: [req('c')]
			})
		).toThrow(ValidationError);
	});

	it('not needed, accepted: removes the item and keeps the note', () => {
		const gap = gapList();
		proposeRewrite(app, ai, e.id, gap.id, {
			action: 'not_needed',
			explanation: 'This is a point for the auditor to raise, not something the auditee shows.',
			note: 'Raise the gap list with the CISO'
		});
		const r = acceptRewrite(app, human, e.id, gap.id);
		expect(r.item).toBeNull();
		expect(item(gap.id)).toBeUndefined();
		expect(listNotes(app, e.id).map((n) => n.text)).toEqual(['Raise the gap list with the CISO']);
	});

	it('rejecting clears the proposal; the history keeps it', () => {
		const gap = gapList();
		proposeRewrite(app, ai, e.id, gap.id, { action: 'rewrite', explanation: 'Why', text: 'Incident log' });
		expect(() => rejectRewrite(app, ai, e.id, gap.id)).toThrow(ForbiddenError);
		expect(rejectRewrite(app, human, e.id, gap.id)).toMatchObject({ text: gap.text, rewrite: null });
		const history = getItemHistory(app, 'evidence_item', gap.id);
		expect(history.map((h) => h.note)).toEqual(
			expect.arrayContaining(['Rewrite rejected', 'Rewrite proposed'])
		);
	});

	it('a newer proposal replaces the one waiting, and an AI edit of the item itself still makes it proposed', () => {
		const gap = gapList();
		proposeRewrite(app, ai, e.id, gap.id, { action: 'rewrite', explanation: 'Why', text: 'Incident log' });
		proposeRewrite(app, ai, e.id, gap.id, { action: 'not_needed', explanation: 'Not evidence' });
		expect(item(gap.id)).toMatchObject({ proposed: false, rewrite: { action: 'not_needed' } });
		// The guard rail is unchanged for the item's own fields.
		updateEvidence(app, ai, e.id, gap.id, item(gap.id)!.version, { text: 'Incident log' });
		expect(item(gap.id)!.proposed).toBe(true);
	});
});

describe('EV identifiers (#122)', () => {
	it('numbers planned evidence per engagement and never reuses a number', () => {
		const a = gapList();
		const b = addEvidence(app, human, e.id, ev.id, { text: 'Incident log', requirement_ids: [req('b')] });
		expect([a.refCode, b.refCode]).toEqual(['EV-1', 'EV-2']);
		removeEvidence(app, human, e.id, b.id);
		expect(addEvidence(app, human, e.id, ev.id, { text: 'Access review' }).refCode).toBe('EV-3');
		expect(resolveEvidence(app, e.id, 'ev-1')).toBe(a.id);
		expect(() => resolveEvidence(app, e.id, 'EV-2')).toThrow(NotFoundError);
		const other = createEngagement(app, human, {
			name: 'Other',
			auditeeName: 'Other SIA',
			startDate: '2026-12-01'
		});
		const ev2 = addEvent(app, human, other.id, { title: 'Kick-off' });
		expect(addEvidence(app, human, other.id, ev2.id, { text: 'Policy' }).refCode).toBe('EV-1');
	});

	it('notes mention planned evidence by its EV code, picked with "@" or typed in the text', () => {
		const a = gapList();
		const option = mentionOptions(app, e.id, ev.id).find((o) => o.type === 'evidence_item')!;
		expect(option).toMatchObject({ id: a.id, label: 'EV-1', hint: a.text });
		const { note } = addNote(app, human, e.id, ev.id, { text: 'They showed the gap list, see ev-1' });
		expect(note.mentions).toEqual([{ type: 'evidence_item', id: a.id, label: 'EV-1' }]);
		expect(resolveMention(app, e.id, { type: 'evidence_item', id: '', label: 'EV-1' })).toMatchObject({
			id: a.id
		});
	});

	it('the migration numbers existing items in plan order: event date and time, then position', () => {
		const late = addEvent(app, human, e.id, { title: 'Late', date: '2026-11-20', start_time: '14:00' });
		const early = addEvent(app, human, e.id, { title: 'Early', date: '2026-11-18', start_time: '09:00' });
		const x1 = addEvidence(app, human, e.id, late.id, { text: 'Late item' });
		const x2 = addEvidence(app, human, e.id, early.id, { text: 'Early item' });
		const x3 = addEvidence(app, human, e.id, early.id, { text: 'Early second' });
		app.sqlite.prepare('UPDATE evidence_item SET ref_code = NULL').run();
		const sql = readFileSync(
			path.resolve(import.meta.dirname, '../../../drizzle/0033_evidence_ref.sql'),
			'utf8'
		)
			.split('--> statement-breakpoint')
			.find((s) => s.includes('UPDATE'))!;
		app.sqlite.exec(sql);
		const code = (id: string) => item(id)!.refCode;
		expect([code(x2.id), code(x3.id), code(x1.id)]).toEqual(['EV-1', 'EV-2', 'EV-3']);
	});
});

describe('where internal requirements are written (#123)', () => {
	it('planned evidence shows the document and section of each internal requirement it tests', async () => {
		const [policy] = await uploadArtifacts(app, human, files, e.id, [
			{ name: 'Access Control Policy.txt', type: 'text/plain', bytes: new TextEncoder().encode('4.3 MFA') }
		]);
		const mfa = addInternal(app, human, e.id, {
			title: 'MFA is enforced',
			section: '4.3',
			artifactId: policy!.artifact!.id,
			implements: [{ requirementId: req('i'), coverage: 'full' }]
		});
		const byHand = addInternal(app, human, e.id, {
			title: 'Passwords are long',
			implements: [{ requirementId: req('i'), coverage: 'partial' }]
		});
		const x = addEvidence(app, human, e.id, ev.id, {
			text: 'MFA settings',
			requirement_ids: [req('i')],
			internal_ids: [mfa.refCode, byHand.refCode]
		});
		expect(x.internalSources).toEqual([
			{
				id: mfa.id,
				ref: mfa.refCode,
				artifactId: policy!.artifact!.id,
				where: 'Access Control Policy.txt, §4.3'
			},
			{ id: byHand.id, ref: byHand.refCode, artifactId: null, where: null }
		]);
		expect(testsLine(x)).toBe(`${mfa.refCode} (Access Control Policy.txt, §4.3), ${byHand.refCode}`);
		const links = evidenceLinks(app, {
			id: x.id,
			engagement_id: e.id,
			requirement_ids: '[]',
			internal_ids: JSON.stringify([mfa.id])
		});
		expect(links.internal[0]).toMatchObject({ where: 'Access Control Policy.txt, §4.3' });
		expect(whereWritten({ document: null, section: 'Annex B' })).toBe('Annex B');
	});
});

describe('statuses from the notes (#128)', () => {
	it('AI proposes a status; accepting sets it, the event Accept all takes links and statuses together', async () => {
		const a = gapList();
		const b = addEvidence(app, human, e.id, ev.id, { text: 'Incident log', requirement_ids: [req('b')] });
		const x = proposeRewrite(app, ai, e.id, a.id, {
			action: 'status',
			status: 'partial',
			explanation: '10:42 "we showed the gap list on screen"'
		});
		expect(x).toMatchObject({
			status: 'planned',
			proposed: false,
			rewrite: { action: 'status', status: 'partial' }
		});
		expect(() =>
			proposeRewrite(app, ai, e.id, b.id, { action: 'status', status: 'planned' as never, explanation: 'x' })
		).toThrow(/received, partial or missing/);
		addEvidenceLink(app, ai, e.id, { artifactId: (await upload('log.txt')).id, evidenceItemId: b.id });
		expect(listProposals(app, e.id, 'evidence_change').map((p) => p.id)).toEqual([a.id]);
		expect(() => acceptEventProposals(app, ai, e.id, ev.id)).toThrow(ForbiddenError);
		expect(acceptEventProposals(app, human, e.id, ev.id)).toEqual({ links: 1, statuses: 1 });
		expect(item(a.id)).toMatchObject({ status: 'partial', rewrite: null });
		expect(item(b.id)!.status).toBe('received');
		expect(getItemHistory(app, 'evidence_item', a.id)[0]).toMatchObject({
			note: 'Partly received, as proposed'
		});
	});

	it('a status proposal is reviewed like any proposal, and is refused when it changes nothing', () => {
		const a = gapList();
		expect(() =>
			proposeRewrite(app, ai, e.id, a.id, { action: 'status', status: 'missing', explanation: 'Not shown' })
		).not.toThrow();
		expect(reviewProposalItems(app, human, e.id, 'evidence_change', [a.id], 'reject')).toMatchObject({
			done: 1
		});
		expect(item(a.id)).toMatchObject({ status: 'planned', rewrite: null });
		expect(() => updateEvidence(app, human, e.id, a.id, item(a.id)!.version, { status: 'missing' })).toThrow(
			/Say why it will not be provided/
		);
		updateEvidence(app, human, e.id, a.id, item(a.id)!.version, {
			status: 'missing',
			closed_reason: 'HR will not share it'
		});
		expect(item(a.id)!.closedReason).toBe('HR will not share it');
		expect(() =>
			proposeRewrite(app, ai, e.id, a.id, { action: 'status', status: 'missing', explanation: 'Not shown' })
		).toThrow(/already Will not be provided/);
	});
});

describe('linking a file to planned evidence (#126)', () => {
	it('links one artifact to several items at once, leaving those already linked', async () => {
		const a = gapList();
		const b = addEvidence(app, human, e.id, ev.id, { text: 'Incident log', requirement_ids: [req('b')] });
		const doc = await upload('screen.txt');
		expect(linkToMany(app, human, e.id, doc.id, [a.id], { sufficiency: 'partial' })).toEqual({
			linked: 1,
			already: 0
		});
		expect(linkToMany(app, human, e.id, doc.id, [a.id, b.id], { locator: 'top half' })).toEqual({
			linked: 1,
			already: 1
		});
		expect(
			listLinks(app, e.id, { artifactId: doc.id })
				.map((l) => l.evidenceItemId)
				.sort()
		).toEqual([a.id, b.id].sort());
		expect(item(a.id)!.status).toBe('partial');
		expect(item(b.id)!.status).toBe('received');
		expect(() => linkToMany(app, human, e.id, doc.id, [])).toThrow(ValidationError);
	});

	it('adds planned evidence and links the file to it when nothing fits', async () => {
		const doc = await upload('mfa.txt');
		const x = addEvidenceAndLink(app, human, e.id, ev.id, doc.id, {
			text: 'MFA settings screenshot',
			requirement_ids: [req('i')]
		});
		expect(x).toMatchObject({
			text: 'MFA settings screenshot',
			status: 'received',
			requirementIds: [req('i')]
		});
		expect(listLinks(app, e.id, { artifactId: doc.id })).toHaveLength(1);
		expect(() => addEvidenceAndLink(app, human, e.id, ev.id, doc.id, { text: ' ' })).toThrow(ValidationError);
	});
});

describe('Run, Evidence (#132)', () => {
	it('lists planned evidence of every event, filtered and counted, open first', async () => {
		const later = addEvent(app, human, e.id, {
			title: 'Walkthrough',
			date: '2026-11-20',
			requirement_ids: [req('b')]
		});
		const a = gapList();
		const b = addEvidence(app, human, e.id, later.id, {
			text: 'Incident log',
			requirement_ids: [req('b')],
			criticality: 'high'
		});
		const c = addEvidence(app, human, e.id, later.id, { text: 'Backup report', kind: 'technical' });
		const doc = await upload('log.txt');
		linkToMany(app, human, e.id, doc.id, [c.id]);
		addEvidenceLink(app, ai, e.id, { artifactId: doc.id, evidenceItemId: a.id });

		const all = evidenceRegister(app, e.id);
		expect(all.total).toBe(3);
		expect(all.rows.map((r) => r.item.id)).toEqual([b.id, a.id, c.id]);
		expect(all.counts).toMatchObject({ received: 1, planned: 2 });
		expect(all.rows.find((r) => r.item.id === c.id)!.links).toMatchObject([
			{ title: 'log.txt', status: 'confirmed' }
		]);

		const ids = (f: Parameters<typeof evidenceRegister>[2]) =>
			evidenceRegister(app, e.id, f).rows.map((r) => r.item.id);
		expect(ids({ status: 'open' }).sort()).toEqual([a.id, b.id].sort());
		expect(ids({ status: 'received' })).toEqual([c.id]);
		expect(ids({ event: later.id }).sort()).toEqual([b.id, c.id].sort());
		expect(ids({ requirement: req('i') })).toEqual([a.id]);
		expect(ids({ criticality: 'high' })).toEqual([b.id]);
		expect(ids({ kind: 'technical' })).toEqual([c.id]);
		expect(ids({ proposals: true })).toEqual([a.id]);
		expect(ids({ q: b.refCode.toLowerCase() })).toEqual([b.id]);
		expect(ids({ q: 'incident' })).toEqual([b.id]);
		expect(ids({ sort: 'ref' })).toEqual([a.id, b.id, c.id]);
		expect(evidenceRegister(app, e.id, { status: 'open' }).counts).toMatchObject({ received: 0, planned: 2 });
	});
});

describe('editing an evidence link (#141)', () => {
	it('changes sufficiency, where and excerpt as a new version; the item status follows the confirmed links', async () => {
		const a = gapList();
		const doc = await upload('register.txt');
		const l = addEvidenceLink(app, human, e.id, {
			artifactId: doc.id,
			evidenceItemId: a.id,
			sufficiency: 'supports'
		});
		expect(item(a.id)!.status).toBe('received');
		const edited = editLink(app, human, e.id, l.id, l.version, { sufficiency: 'partial', locator: 'p. 3-8' });
		expect(edited).toMatchObject({
			id: l.id,
			sufficiency: 'partial',
			locator: 'p. 3-8',
			status: 'confirmed'
		});
		expect(item(a.id)!.status).toBe('partial');
		editLink(app, human, e.id, l.id, edited.version, { sufficiency: 'supports' });
		expect(item(a.id)!.status).toBe('received');
		expect(getItemHistory(app, 'evidence_link', l.id).map((h) => h.note)).toContain('Link edited');
		expect(() => editLink(app, ai, e.id, l.id, l.version + 2, { sufficiency: 'partial' })).toThrow(
			ForbiddenError
		);
	});

	it('a proposed link is saved as proposed, or accepted with the changes', async () => {
		const a = gapList();
		const doc = await upload('register.txt');
		const l = addEvidenceLink(app, ai, e.id, {
			artifactId: doc.id,
			evidenceItemId: a.id,
			sufficiency: 'supports'
		});
		const kept = editLink(app, human, e.id, l.id, l.version, { sufficiency: 'partial' });
		expect(kept.status).toBe('proposed');
		expect(item(a.id)!.status).toBe('planned');
		const accepted = editLink(
			app,
			human,
			e.id,
			l.id,
			kept.version,
			{ sufficiency: 'partial' },
			{ accept: true }
		);
		expect(accepted.status).toBe('confirmed');
		expect(item(a.id)!.status).toBe('partial');
	});
});

describe('evidence that will not be provided (#193)', () => {
	it('closes selected items with one reason, records a limitation that Not verified findings name', () => {
		const a = addEvidence(app, human, e.id, ev.id, { text: 'Leaver list', requirement_ids: [req('i')] });
		const b = addEvidence(app, human, e.id, ev.id, { text: 'Risk register', requirement_ids: [req('b')] });
		const c = addEvidence(app, human, e.id, ev.id, { text: 'Policy', requirement_ids: [req('b')] });
		updateEvidence(app, human, e.id, c.id, c.version, { status: 'received' });
		const units = unitCards(app, e.id);
		const unitOf = (r: string) => units.find((u) => u.requirementId === r)!.unitId;
		const na = (code: string) => findingScaleOf(app, e.id).find((v) => v.code === code)!.id;
		const draft = saveDraft(app, human, e.id, unitOf(req('i')), {
			findingValueId: na('na'),
			rationale: 'Leaver list not received.'
		});

		expect(() => closeEvidence(app, ai, e.id, [a.id], { reason: 'x' })).toThrow(ForbiddenError);
		expect(() => closeEvidence(app, human, e.id, [a.id], { reason: ' ' })).toThrow(/Say why/);
		expect(() => closeEvidence(app, human, e.id, [c.id], { reason: 'No' })).toThrow(/no longer expected/);
		const r = closeEvidence(app, human, e.id, [a.id, b.id, c.id], {
			reason: 'HR will not share personal data',
			limitation: 'new'
		});
		expect(r).toMatchObject({ closed: 2, named: 1 });
		expect(r.limitation!.text).toMatch(/^Not provided: EV-\d+ Leaver list; EV-\d+ Risk register$/);
		expect(r.limitation!.reason).toBe('HR will not share personal data');
		expect(item(a.id)).toMatchObject({ status: 'missing', closedReason: 'HR will not share personal data' });
		expect(item(c.id)!.status).toBe('received');
		expect(listFindings(app, e.id).find((f) => f.id === draft.id)!.limitationIds).toEqual([r.limitation!.id]);

		// Step 4.3 no longer waits for them.
		const sub = engagementOverview(app, e.id)
			.path.steps.flatMap((s) => s.subs)
			.find((x) => x.key === 'report')!;
		expect(sub.fact).toMatch(/0 evidence still open$/);

		// Another status clears the reason.
		updateEvidence(app, human, e.id, a.id, item(a.id)!.version, { status: 'received' });
		expect(item(a.id)!.closedReason).toBeNull();
	});

	it('an accepted AI proposal to close keeps its explanation as the reason', () => {
		const a = gapList();
		proposeRewrite(app, ai, e.id, a.id, {
			action: 'status',
			status: 'missing',
			explanation: 'The CEO said at 10:42 that no such list exists.'
		});
		acceptRewrite(app, human, e.id, a.id);
		expect(item(a.id)).toMatchObject({
			status: 'missing',
			closedReason: 'The CEO said at 10:42 that no such list exists.'
		});
	});

	it('step 4.3 points at the evidence still expected', () => {
		gapList();
		const sub = engagementOverview(app, e.id)
			.path.steps.flatMap((s) => s.subs)
			.find((x) => x.key === 'report')!;
		expect(sub).toMatchObject({ screen: '/run/evidence?status=waiting' });
		expect(evidenceRegister(app, e.id, { status: 'waiting' }).rows).toHaveLength(1);
	});
});
