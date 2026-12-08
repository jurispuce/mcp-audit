import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppDatabase } from '#lib/db/client.ts';
import { createTestDatabase } from '#lib/db/test-db.ts';
import { addMentionedDocument, getArtifact, listArtifacts, uploadArtifacts } from './artifacts';
import './entities';
import { createEngagement, type Engagement } from './engagements';
import { NotFoundError, ValidationError } from './errors';
import { addNote, listNotes } from './execution';
import { getItemHistory } from './items';
import { joinCandidates, joinMentionedDocument, receiveMentioned, receiveMentionedAsText } from './mentioned';
import { addEvent, type PlanEvent } from './planning';
import { createFirstAdmin } from './users';
import type { Actor } from './write';

let app: AppDatabase;
let human: Actor;
let e: Engagement;
let ev: PlanEvent;
let files: string;
const pdf = (s: string, name = 'MR-2026-12 Management review report.txt') => ({
	name,
	type: 'text/plain',
	bytes: new TextEncoder().encode(s)
});

const upload = async (engagementId: string, text: string) =>
	(await uploadArtifacts(app, human, files, engagementId, [pdf(text)]))[0]!.artifact!;

beforeEach(async () => {
	app = createTestDatabase();
	const a = await createFirstAdmin(app, {
		name: 'Juris',
		email: 'juris@example.test',
		password: 'correct horse battery'
	});
	human = { userId: a.id, channel: 'ui' };
	e = createEngagement(app, human, { name: 'Audit', auditeeName: 'Auditee SIA', startDate: '2026-11-16' });
	ev = addEvent(app, human, e.id, { title: 'Interview' });
	files = mkdtempSync(path.join(tmpdir(), 'mcpa-join-'));
});
afterEach(() => {
	app.close();
	rmSync(files, { recursive: true, force: true });
});

/** A note on the event that mentions "Management review minutes", not received yet. */
function mentioned() {
	addNote(app, human, e.id, ev.id, {
		text: 'They hold a management review each year',
		mentions: [{ type: 'artifact', id: '', label: 'Management review minutes' }]
	});
	return listArtifacts(app, e.id).find((a) => a.state === 'mentioned')!;
}

describe('a mentioned document that was already received (#185)', () => {
	it('joins it when the same file is added: the note mentions the received one, the mention is gone', async () => {
		const received = await upload(e.id, 'Minutes of the review');
		const m = mentioned();
		const r = await receiveMentioned(
			app,
			human,
			files,
			e.id,
			m.id,
			pdf('Minutes of the review', 'other.txt')
		);
		expect(r.joined).toBe(true);
		expect(r.artifact.id).toBe(received.id);
		expect(listArtifacts(app, e.id).map((a) => a.id)).toEqual([received.id]);
		const note = listNotes(app, e.id, { eventId: ev.id })[0]!;
		expect(note.mentions).toEqual([{ type: 'artifact', id: received.id, label: received.displayName }]);
		expect(getItemHistory(app, 'artifact', m.id)[0]).toMatchObject({
			note: `Received as ${received.displayName}`
		});
		expect(() => getArtifact(app, m.id)).toThrow(NotFoundError);
	});

	it('receives a new file as before', async () => {
		const m = mentioned();
		const r = await receiveMentioned(app, human, files, e.id, m.id, pdf('New minutes'));
		expect(r).toMatchObject({ joined: false, artifact: { id: m.id, state: 'received' } });
	});

	it('joins it when the same text is added', async () => {
		const m1 = addMentionedDocument(app, human, e.id, 'Answer by email');
		receiveMentionedAsText(app, human, files, e.id, m1.id, { text: 'We review access monthly.' });
		const m2 = addMentionedDocument(app, human, e.id, 'Access review answer');
		const r = receiveMentionedAsText(app, human, files, e.id, m2.id, { text: 'We review access monthly.' });
		expect(r).toMatchObject({ joined: true, artifact: { id: m1.id } });
	});

	it('is joined by hand to a document picked from the received ones, keeping the kind it was named as', async () => {
		const received = await upload(e.id, 'Minutes');
		const m = addMentionedDocument(app, human, e.id, 'Management review minutes', { kind: 'record' });
		expect(joinCandidates(app, e.id).map((c) => c.id)).toEqual([received.id]);
		const a = joinMentionedDocument(app, human, e.id, m.id, received.id);
		expect(a).toMatchObject({ id: received.id, kind: 'record' });
		expect(() => joinMentionedDocument(app, human, e.id, m.id, received.id)).toThrow(NotFoundError);
	});

	it('only joins a received document of the same engagement', async () => {
		const m = mentioned();
		const other = addMentionedDocument(app, human, e.id, 'Still mentioned');
		expect(() => joinMentionedDocument(app, human, e.id, m.id, other.id)).toThrow(ValidationError);
		const e2 = createEngagement(app, human, {
			name: 'Other',
			auditeeName: 'Other SIA',
			startDate: '2026-11-16'
		});
		const elsewhere = await upload(e2.id, 'Minutes');
		expect(() => joinMentionedDocument(app, human, e.id, m.id, elsewhere.id)).toThrow(NotFoundError);
		expect(getArtifact(app, m.id).state).toBe('mentioned');
	});
});
