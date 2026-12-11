import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppDatabase } from '#lib/db/client.ts';
import { createTestDatabase } from '#lib/db/test-db.ts';
import './entities';
import { createEngagement, type Engagement } from './engagements';
import { ForbiddenError, ValidationError } from './errors';
import {
	addNote,
	closeNote,
	editNote,
	listNotes,
	reopenNote,
	suspectedIssues,
	updateNote
} from './execution';
import { unitCards } from './findings';
import { getItemHistory } from './items';
import { findRequirement, getSourceByCode } from './library';
import { importBuiltInSource } from './library-import';
import { addPerson } from './people';
import { addEvent, addEvidence, listEvidence, type PlanEvent } from './planning';
import { selectRequirements } from './selection';
import { createFirstAdmin } from './users';
import type { Actor } from './write';

let app: AppDatabase;
let human: Actor;
let ai: Actor;
let e: Engagement;
let ev: PlanEvent;
const req = (p: string) => findRequirement(app, getSourceByCode(app, 'nis2')!.id, `Art. 21(2)(${p})`)!.id;

beforeEach(async () => {
	app = createTestDatabase();
	const a = await createFirstAdmin(app, {
		name: 'Juris',
		email: 'juris@example.test',
		password: 'correct horse battery'
	});
	human = { userId: a.id, channel: 'ui' };
	ai = { userId: a.id, agent: 'Claude', channel: 'ai' };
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
	ev = addEvent(app, human, e.id, { title: 'Interview', requirement_ids: [req('b'), req('i')] });
});
afterEach(() => app.close());

const issue = () =>
	addNote(app, ai, e.id, ev.id, {
		type: 'issue',
		text: 'Segregation of duties seems missing',
		mentions: [{ type: 'requirement', id: req('i'), label: 'Art. 21(2)(i)' }]
	}).note;

describe('event notes: edit and close (#127)', () => {
	it('a false positive keeps the note, records why and who, and no longer counts as a suspected issue', () => {
		const n = issue();
		expect(n.writtenBy).toBe('Claude');
		expect(suspectedIssues(app, e.id, req('i'))).toHaveLength(1);
		expect(() => closeNote(app, human, e.id, n.id, 'false_positive')).toThrow(ValidationError);
		expect(() => closeNote(app, ai, e.id, n.id, 'false_positive', 'Compensated')).toThrow(ForbiddenError);
		const closed = closeNote(app, human, e.id, n.id, 'false_positive', 'Compensated by review logs');
		expect(closed).toMatchObject({
			resolution: 'false_positive',
			resolutionReason: 'Compensated by review logs',
			resolvedBy: 'Juris'
		});
		expect(suspectedIssues(app, e.id, req('i'))).toEqual([]);
		const card = unitCards(app, e.id).find((c) => c.requirementId === req('i'))!;
		expect(card.suspectedIssues).toEqual([]);
		expect(card.dismissedIssues).toMatchObject([
			{ id: n.id, resolutionReason: 'Compensated by review logs' }
		]);
		expect(listNotes(app, e.id)).toHaveLength(1);

		reopenNote(app, human, e.id, n.id);
		expect(suspectedIssues(app, e.id, req('i'))).toHaveLength(1);
		expect(getItemHistory(app, 'note', n.id).map((h) => h.note)).toEqual(
			expect.arrayContaining(['False positive: Compensated by review logs', 'Reopened'])
		);
	});

	it('only an issue is a false positive and only a promise is fulfilled; AI cannot close through a write', () => {
		const n = issue();
		expect(() => closeNote(app, human, e.id, n.id, 'fulfilled')).toThrow(/Only a promise/);
		expect(() =>
			updateNote(app, ai, e.id, n.id, n.version, { resolution: 'false_positive' } as never)
		).toThrow(ForbiddenError);
	});

	it('editing changes text and type; mentions follow the text, EV and INT codes included', () => {
		const item = addEvidence(app, human, e.id, ev.id, { text: 'Leaver list', requirement_ids: [req('i')] });
		const n = issue();
		const edited = editNote(app, human, e.id, n.id, n.version, {
			text: `Only a remark: leavers handled, see ${item.refCode}`,
			type: 'note'
		});
		expect(edited.type).toBe('note');
		expect(edited.mentions).toEqual([{ type: 'evidence_item', id: item.id, label: item.refCode }]);
		// AI may edit a note too (#252): a new version, written as Claude on behalf of the user.
		expect(editNote(app, ai, e.id, n.id, edited.version, { text: 'x', type: 'note' })).toMatchObject({
			text: 'x'
		});
	});

	it('a promise edited with who and when sets its planned evidence; withdrawing sets it back to planned', () => {
		const head = addPerson(app, human, e.auditeeId, { role: 'Head of IT' });
		const item = addEvidence(app, human, e.id, ev.id, { text: 'Leaver list', requirement_ids: [req('i')] });
		const { note } = addNote(app, human, e.id, ev.id, {
			type: 'promise',
			text: `Will send ${item.refCode}`,
			mentions: [{ type: 'person', id: head.id, label: 'Head of IT' }]
		});
		const status = () => listEvidence(app, e.id).find((x) => x.id === item.id)!;
		expect(status().status).toBe('promised');
		editNote(app, human, e.id, note.id, note.version, {
			text: `Will send ${item.refCode} next week`,
			type: 'promise',
			promisedBy: 'Head of IT',
			due: '2026-12-10'
		});
		expect(status()).toMatchObject({
			status: 'promised',
			promisedBy: 'Head of IT',
			promisedDue: '2026-12-10'
		});
		closeNote(app, human, e.id, note.id, 'withdrawn', 'They use the access review instead');
		expect(status()).toMatchObject({ status: 'planned', promisedBy: null, promisedDue: null });
	});
});
