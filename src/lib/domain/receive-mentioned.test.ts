import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppDatabase } from '#lib/db/client.ts';
import { createTestDatabase } from '#lib/db/test-db.ts';
import {
	addMentionedDocument,
	getArtifact,
	getArtifactText,
	receiveMentionedFile,
	receiveMentionedText,
	uploadArtifacts
} from './artifacts';
import './entities';
import { createEngagement, type Engagement } from './engagements';
import { ValidationError } from './errors';
import { addNote } from './execution';
import { getItemHistory } from './items';
import { addEvent, type PlanEvent } from './planning';
import { createFirstAdmin } from './users';
import type { Actor } from './write';

let app: AppDatabase;
let human: Actor;
let e: Engagement;
let ev: PlanEvent;
let files: string;
const csv = (s: string) => ({ name: 'register.csv', type: 'text/csv', bytes: new TextEncoder().encode(s) });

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
	files = mkdtempSync(path.join(tmpdir(), 'mcpa-receive-'));
});
afterEach(() => {
	app.close();
	rmSync(files, { recursive: true, force: true });
});

describe('a mentioned document arrives (#137)', () => {
	it('gets its file: same id, title, event and mentions, received with the file and its text', async () => {
		const { effects } = addNote(app, human, e.id, ev.id, {
			text: 'They will send the register',
			mentions: [{ type: 'artifact', id: '', label: 'Register of legal requirements' }]
		});
		expect(effects[0]).toContain('recorded as mentioned');
		const m = addMentionedDocument(app, human, e.id, 'Annual access review record', { eventId: ev.id });
		const a = await receiveMentionedFile(app, human, files, e.id, m.id, csv('law,owner\nGDPR,CISO\n'));
		expect(a).toMatchObject({
			id: m.id,
			state: 'received',
			displayName: 'Annual access review record',
			eventId: ev.id,
			filename: 'register.csv',
			textStatus: 'extracted'
		});
		expect(getArtifactText(app, m.id).text).toContain('GDPR');
		expect(getItemHistory(app, 'artifact', m.id)[0]).toMatchObject({ note: 'Received: file register.csv' });
		await expect(receiveMentionedFile(app, human, files, e.id, m.id, csv('again'))).rejects.toThrow(
			/already received/
		);
	});

	it('refuses a file already in the engagement, pointing to it', async () => {
		await uploadArtifacts(app, human, files, e.id, [csv('same')]);
		const m = addMentionedDocument(app, human, e.id, 'Register');
		await expect(receiveMentionedFile(app, human, files, e.id, m.id, csv('same'))).rejects.toThrow(
			/already in the engagement as register.csv/
		);
		expect(getArtifact(app, m.id).state).toBe('mentioned');
	});

	it('gets its text, for example an answer by email, with who it came from', () => {
		const m = addMentionedDocument(app, human, e.id, 'Customer agreement template (DORA specifics)');
		expect(() => receiveMentionedText(app, human, files, e.id, m.id, { text: '  ' })).toThrow(
			ValidationError
		);
		const a = receiveMentionedText(app, human, files, e.id, m.id, {
			text: 'Clause 12 covers DORA Art. 30 exit rights.',
			receivedFrom: 'CEO by email'
		});
		expect(a).toMatchObject({ state: 'received', textStatus: 'extracted', receivedFrom: 'CEO by email' });
		expect(getArtifactText(app, m.id).text).toContain('Clause 12');
		expect(getItemHistory(app, 'artifact', m.id)[0]).toMatchObject({ note: 'Received as text' });
	});
});
