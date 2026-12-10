import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDatabase } from '#lib/db/client.ts';
import { createTestDatabase } from '#lib/db/test-db.ts';
import './entities';
import { createEngagement, getEngagement, updateEngagement, type Engagement } from './engagements';
import { ForbiddenError, ValidationError } from './errors';
import { getItemHistory } from './items';
import { findRequirement, getSourceByCode } from './library';
import { importBuiltInSource } from './library-import';
import { engagementOverview } from './overview';
import { addPerson } from './people';
import {
	acceptAllEvents,
	acceptEvent,
	addEvent,
	addEvidence,
	coverage,
	listEvents,
	listEvidence,
	planState,
	rejectEvent,
	removeEvent,
	setEventRequirement,
	setEvidenceRequirement,
	dropEvidenceFor,
	setPlanStatus,
	updateEvent,
	updateEvidence
} from './planning';
import { addRisk } from './risks';
import { selectRequirements } from './selection';
import { createFirstAdmin } from './users';
import type { Actor } from './write';

let app: AppDatabase;
let human: Actor;
let ai: Actor;
let e: Engagement;
const req = (p: string) => findRequirement(app, getSourceByCode(app, 'nis2')!.id, `Art. 21(2)(${p})`)!.id;

beforeEach(async () => {
	app = createTestDatabase();
	const a = await createFirstAdmin(app, {
		name: 'Ada',
		email: 'ada@example.test',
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
	selectRequirements(app, human, e.id, [req('b'), req('c'), req('i'), req('j')]);
});
afterEach(() => {
	app.close();
	vi.useRealTimers();
});

describe('planning schema (#45)', () => {
	it('stores events with format, date, time, duration, participants, requirements, status and the proposed flag', () => {
		const head = addPerson(app, human, e.auditeeId, { role: 'Head of IT', name: 'Ilze' });
		const ev = addEvent(app, human, e.id, {
			title: 'Access interview',
			format: 'interview',
			date: '2026-11-17',
			start_time: '10:00',
			duration_min: 90,
			participant_ids: [head.id],
			participants_note: 'Service desk lead',
			requirement_ids: [req('i'), req('j')]
		});
		expect(ev).toMatchObject({
			formatLabel: 'Interview',
			durationMin: 90,
			status: 'planned',
			proposed: false,
			participantsLine: 'Head of IT (Ilze), Service desk lead'
		});
		expect(ev.requirements.map((r) => r.refCode)).toEqual(['Art. 21(2)(i)', 'Art. 21(2)(j)']);
		expect(() => addEvent(app, human, e.id, { title: 'x', requirement_ids: [req('a')] })).toThrow(/selected/);
		expect(() => addEvent(app, human, e.id, { title: 'x', participant_ids: ['nobody'] })).toThrow(
			ValidationError
		);
		expect(() => addEvent(app, human, e.id, { title: 'x', start_time: '25:00' })).toThrow(ValidationError);
		expect(() => addEvent(app, human, e.id, { title: '' })).toThrow(ValidationError);
		expect(updateEvent(app, human, e.id, ev.id, ev.version, { status: 'held' }).status).toBe('held');
	});

	it('stores planned evidence with kind, criticality from the highest linked risk, requirements, scope and promise', () => {
		addRisk(app, human, e.id, { title: 'Leavers', level: 'high', requirement_ids: [req('i')] });
		const ev = addEvent(app, human, e.id, {
			title: 'Access interview',
			requirement_ids: [req('i'), req('b')]
		});
		const high = addEvidence(app, human, e.id, ev.id, {
			text: 'Leaver list 2026',
			requirement_ids: [req('i')]
		});
		const medium = addEvidence(app, human, e.id, ev.id, {
			text: 'Incident log',
			kind: 'record',
			requirement_ids: [req('b')]
		});
		expect(high).toMatchObject({
			criticality: 'high',
			kind: 'record',
			status: 'planned',
			scopeName: 'All scopes',
			requirementRefs: ['Art. 21(2)(i)']
		});
		expect(medium.criticality).toBe('medium');
		const promised = updateEvidence(app, human, e.id, medium.id, medium.version, {
			status: 'promised',
			promised_by: 'Head of IT',
			promised_due: '2026-11-20'
		});
		expect(promised).toMatchObject({
			status: 'promised',
			promisedBy: 'Head of IT',
			promisedDue: '2026-11-20'
		});
		expect(() => addEvidence(app, human, e.id, ev.id, { text: 'x', requirement_ids: [req('a')] })).toThrow(
			/selected/
		);
		expect(() => addEvidence(app, human, e.id, ev.id, { text: 'x', scope_id: 'nope' })).toThrow(/scope/i);
		expect(listEvents(app, e.id)[0]!.evidence).toEqual({ total: 2, received: 0, open: 2 });
	});

	it('sorts events by date and time, undated last', () => {
		addEvent(app, human, e.id, { title: 'Later', date: '2026-11-18', start_time: '09:00' });
		addEvent(app, human, e.id, { title: 'Undated' });
		addEvent(app, human, e.id, { title: 'Afternoon', date: '2026-11-17', start_time: '14:00' });
		addEvent(app, human, e.id, { title: 'Morning', date: '2026-11-17', start_time: '09:30' });
		expect(listEvents(app, e.id).map((x) => x.title)).toEqual(['Morning', 'Afternoon', 'Later', 'Undated']);
	});
});

describe('AI-drafted events (#46)', () => {
	it('are proposed, editable before acceptance, and only a person accepts or rejects them', () => {
		const draft = addEvent(app, ai, e.id, {
			title: 'Incident handling interview',
			requirement_ids: [req('b')]
		});
		expect(draft.proposed).toBe(true);
		expect(() => addEvent(app, ai, e.id, { title: 'x', proposed: 0 } as never)).toThrow(ForbiddenError);
		const evid = addEvidence(app, ai, e.id, draft.id, { text: 'Incident log for 2026' });
		expect(evid.proposed).toBe(true);
		const edited = updateEvent(app, human, e.id, draft.id, draft.version, { date: '2026-11-19' });
		expect(edited).toMatchObject({ proposed: true, date: '2026-11-19' });
		expect(() => acceptEvent(app, ai, e.id, draft.id)).toThrow(ForbiddenError);
		const accepted = acceptEvent(app, human, e.id, draft.id);
		expect(accepted.proposed).toBe(false);
		expect(listEvidence(app, e.id, { eventId: draft.id })[0]!.proposed).toBe(false);
		expect(getItemHistory(app, 'event', draft.id)[0]).toMatchObject({ note: 'Accepted' });
	});

	it('reject removes the draft with its evidence; accept all accepts the rest', () => {
		const a = addEvent(app, ai, e.id, { title: 'A' });
		addEvidence(app, ai, e.id, a.id, { text: 'x' });
		addEvent(app, ai, e.id, { title: 'B' });
		addEvent(app, ai, e.id, { title: 'C' });
		rejectEvent(app, human, e.id, a.id);
		expect(listEvidence(app, e.id)).toEqual([]);
		expect(acceptAllEvents(app, human, e.id)).toBe(2);
		expect(listEvents(app, e.id).map((x) => `${x.title}:${x.proposed}`)).toEqual(['B:false', 'C:false']);
	});

	it('removing an event removes its planned evidence, both kept in history', () => {
		const ev = addEvent(app, human, e.id, { title: 'Walkthrough', format: 'walkthrough' });
		const x = addEvidence(app, human, e.id, ev.id, { text: 'Server room access log' });
		removeEvent(app, human, e.id, ev.id);
		expect(listEvents(app, e.id)).toEqual([]);
		expect(getItemHistory(app, 'evidence_item', x.id)[0]!.summary).toBe('Deleted');
	});
});

describe('plan status (#47)', () => {
	it('goes draft, sent, agreed, back to draft and reopen; people only', () => {
		expect(() => setPlanStatus(app, ai, e.id, e.version, 'sent')).toThrow(ForbiddenError);
		expect(() => setPlanStatus(app, human, e.id, e.version, 'agreed')).toThrow(/draft/);
		let now = setPlanStatus(app, human, e.id, e.version, 'sent');
		expect(now.planStatus).toBe('sent');
		now = setPlanStatus(app, human, e.id, now.version, 'draft');
		now = setPlanStatus(app, human, e.id, now.version, 'sent');
		now = setPlanStatus(app, human, e.id, now.version, 'agreed');
		expect(planState(app, now)).toMatchObject({ status: 'agreed', changedSince: false, next: ['draft'] });
		now = setPlanStatus(app, human, e.id, now.version, 'draft');
		expect(getItemHistory(app, 'engagement', e.id)[0]).toMatchObject({ note: 'Plan reopened' });
		expect(() => updateEngagement(app, ai, e.id, now.version, { plan_status: 'sent' })).toThrow(
			ForbiddenError
		);
	});

	it('keeps events editable in every state and flags changes made after sending', () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-11-16T09:00:00Z'));
		const ev = addEvent(app, human, e.id, { title: 'Access interview', requirement_ids: [req('i')] });
		vi.setSystemTime(new Date('2026-11-16T10:00:00Z'));
		const sent = setPlanStatus(app, human, e.id, e.version, 'sent');
		expect(planState(app, sent).changedSince).toBe(false);
		vi.setSystemTime(new Date('2026-11-16T11:00:00Z'));
		updateEvent(app, human, e.id, ev.id, ev.version, { start_time: '11:00' });
		expect(planState(app, getEngagement(app, e.id)).changedSince).toBe(true);
		vi.setSystemTime(new Date('2026-11-16T12:00:00Z'));
		const agreed = setPlanStatus(app, human, e.id, sent.version, 'agreed');
		expect(planState(app, agreed).changedSince).toBe(false);
		vi.setSystemTime(new Date('2026-11-16T13:00:00Z'));
		addEvidence(app, human, e.id, ev.id, { text: 'Leaver list' });
		expect(planState(app, getEngagement(app, e.id)).changedSince).toBe(true);
	});
});

describe('coverage (#48)', () => {
	it('lists events per requirement, uncovered first; a requirement can be in several events', () => {
		const a = addEvent(app, human, e.id, { title: 'Access interview', requirement_ids: [req('i')] });
		const b = addEvent(app, human, e.id, {
			title: 'MFA test',
			format: 'technical_test',
			requirement_ids: [req('i')]
		});
		let c = coverage(app, e.id);
		expect(c).toMatchObject({ covered: 1, total: 4 });
		expect(c.rows.map((r) => r.refCode)).toEqual([
			'Art. 21(2)(b)',
			'Art. 21(2)(c)',
			'Art. 21(2)(j)',
			'Art. 21(2)(i)'
		]);
		expect(c.rows[3]!.events.map((x) => x.title)).toEqual(['Access interview', 'MFA test']);
		setEventRequirement(app, human, e.id, b.id, req('j'), true);
		setEventRequirement(app, human, e.id, a.id, req('i'), false);
		c = coverage(app, e.id);
		expect(c.covered).toBe(2);
		expect(c.rows.find((r) => r.refCode === 'Art. 21(2)(i)')!.events.map((x) => x.title)).toEqual([
			'MFA test'
		]);
	});
});

describe('Home audit path, Plan and Run (#115)', () => {
	it('draft is done with accepted events and evidence, agree with the plan agreed; hold when every event is held', () => {
		const ev = addEvent(app, human, e.id, { title: 'Access interview', requirement_ids: [req('i')] });
		const x = addEvidence(app, human, e.id, ev.id, { text: 'Leaver list' });
		const sub = (k: string) =>
			engagementOverview(app, e.id)
				.path.steps.flatMap((s) => s.subs)
				.find((y) => y.key === k)!;
		expect(sub('draft')).toMatchObject({ number: '3.2', done: true, fact: '1 event, 1 evidence item' });
		expect(sub('agree')).toMatchObject({ number: '3.4', done: false, fact: 'Plan draft' });
		const sent = setPlanStatus(app, human, e.id, e.version, 'sent');
		setPlanStatus(app, human, e.id, sent.version, 'agreed');
		expect(sub('agree').done).toBe(true);
		expect(sub('hold')).toMatchObject({ number: '4.1', done: false, fact: '0 of 1 event held' });
		expect(sub('report').fact).toBe('1 evidence still open');
		updateEvidence(app, human, e.id, x.id, x.version, { status: 'received' });
		expect(sub('report').fact).toBe('0 evidence still open');
		// Held, nothing open: done without any post-event report exported (#224).
		updateEvent(app, human, e.id, ev.id, ev.version, { status: 'held' });
		expect(sub('report')).toMatchObject({
			number: '4.3',
			title: 'Close the open evidence',
			done: true,
			fact: '0 evidence still open · 0 of 1 post-event report exported, optional'
		});
	});
});

describe('planned evidence and internal requirements (#117)', () => {
	it('links internal requirements by code, by id and from the text; refuses another auditee’s', async () => {
		const { addInternal } = await import('./internal');
		const { getItem } = await import('./items');
		await import('./execution');
		const leavers = addInternal(app, human, e.id, { title: 'Leavers disabled within a day' });
		const reviews = addInternal(app, human, e.id, { title: 'Access reviewed every six months' });
		const ev = addEvent(app, human, e.id, { title: 'Access interview', requirement_ids: [req('i')] });

		// Named in the text: linked. Asked for by code: linked.
		const x = addEvidence(app, human, e.id, ev.id, {
			text: `Leaver list with disable dates (${leavers.refCode})`,
			internal_ids: [reviews.refCode.toLowerCase()]
		});
		expect(x.internalIds.sort()).toEqual([leavers.id, reviews.id].sort());
		expect(x.internalRefs.sort()).toEqual([leavers.refCode, reviews.refCode].sort());

		// An edit that leaves the text alone keeps the links; one that asks for fewer removes them.
		const y = updateEvidence(app, human, e.id, x.id, x.version, { criticality: 'high' });
		expect(y.internalIds).toHaveLength(2);
		const z = updateEvidence(app, human, e.id, x.id, y.version, {
			text: 'Leaver list',
			internal_ids: [leavers.id]
		});
		expect(z.internalRefs).toEqual([leavers.refCode]);

		// The item sheet's Links tab: requirements, internal requirements, documents.
		const item = getItem(app, 'evidence_item', x.id);
		expect(item.counts.links).toBe(2);
		expect(item.extra).toMatchObject({
			kind: 'evidence_links',
			requirements: [{ id: req('i'), ref: 'Art. 21(2)(i)' }],
			internal: [{ id: leavers.id, ref: leavers.refCode }],
			documents: []
		});

		// An unknown code is refused; so is another auditee's internal requirement.
		expect(() => addEvidence(app, human, e.id, ev.id, { text: 'x', internal_ids: ['INT-999'] })).toThrow(
			'INT-999 is not an internal requirement of this engagement.'
		);
		const other = createEngagement(app, human, {
			name: 'Other',
			auditeeName: 'Other SIA',
			startDate: '2026-11-16'
		});
		const theirs = addInternal(app, human, other.id, { title: 'Their rule' });
		expect(() => addEvidence(app, human, e.id, ev.id, { text: 'y', internal_ids: [theirs.id] })).toThrow(
			ValidationError
		);
		// A code in the text that is no internal requirement here links nothing.
		const w = addEvidence(app, human, e.id, ev.id, { text: 'See INT-998' });
		expect(w.internalIds).toEqual([]);
	});
});

describe('evidence linked from the requirement page (#214)', () => {
	it('links planned evidence to a requirement and unlinks it, each a new version, the item kept', () => {
		const ev = addEvent(app, human, e.id, {
			title: 'Access interview',
			format: 'interview',
			date: '2026-11-17'
		});
		const x = addEvidence(app, human, e.id, ev.id, { text: 'Leaver list 2026', requirement_ids: [req('i')] });
		const linked = setEvidenceRequirement(app, human, e.id, x.id, req('j'), true);
		expect(linked.requirementIds).toEqual([req('i'), req('j')]);
		expect(linked.version).toBe(x.version + 1);
		// Linking again changes nothing.
		expect(setEvidenceRequirement(app, human, e.id, x.id, req('j'), true).version).toBe(linked.version);
		const unlinked = setEvidenceRequirement(app, human, e.id, x.id, req('i'), false);
		expect(unlinked.requirementIds).toEqual([req('j')]);
		expect(listEvidence(app, e.id).map((y) => y.id)).toContain(x.id);
		expect(getItemHistory(app, 'evidence_item', x.id).length).toBeGreaterThanOrEqual(3);
		expect(() => setEvidenceRequirement(app, human, e.id, 'nope', req('i'), true)).toThrow(/not found/);
	});
});

describe('evidence a requirement does not need (#216)', () => {
	it('unlinks it while another requirement uses it, and removes it from the plan when none does', () => {
		const ev = addEvent(app, human, e.id, {
			title: 'Access interview',
			format: 'interview',
			date: '2026-11-17'
		});
		const x = addEvidence(app, human, e.id, ev.id, {
			text: 'Leaver list 2026',
			requirement_ids: [req('i'), req('j')]
		});
		const first = dropEvidenceFor(app, human, e.id, x.id, req('i'));
		expect(first.removed).toBe(false);
		expect(first.item.requirementIds).toEqual([req('j')]);
		const second = dropEvidenceFor(app, human, e.id, x.id, req('j'));
		expect(second.removed).toBe(true);
		expect(listEvidence(app, e.id).map((y) => y.id)).not.toContain(x.id);
	});
});
