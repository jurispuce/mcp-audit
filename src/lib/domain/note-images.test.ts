import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppDatabase } from '#lib/db/client.ts';
import { createTestDatabase } from '#lib/db/test-db.ts';
import { listArtifacts } from './artifacts';
import './entities';
import { createEngagement, type Engagement } from './engagements';
import { ValidationError } from './errors';
import { listNotes } from './execution';
import { addNoteWithImages } from './note-images';
import { addEvent, type PlanEvent } from './planning';
import { createFirstAdmin } from './users';
import type { Actor } from './write';

let app: AppDatabase;
let human: Actor;
let e: Engagement;
let ev: PlanEvent;
let files: string;
const png = (n: number) => ({
	name: `Screenshot 2026-12-03 10.42${n > 1 ? ` (${n})` : ''}.png`,
	type: 'image/png',
	bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n])
});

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
	files = mkdtempSync(path.join(tmpdir(), 'mcpa-paste-'));
});
afterEach(() => {
	app.close();
	rmSync(files, { recursive: true, force: true });
});

describe('images pasted into a note (#124)', () => {
	it('stores each image as evidence captured at the event, mentioned by the note', async () => {
		const r = await addNoteWithImages(app, human, files, e.id, ev.id, { text: 'MFA settings shown' }, [
			png(1),
			png(2)
		]);
		expect(r.images).toBe(2);
		const shots = listArtifacts(app, e.id, { eventId: ev.id });
		expect(shots.map((a) => [a.displayName, a.kind])).toEqual([
			['Screenshot 2026-12-03 10.42.png', 'evidence'],
			['Screenshot 2026-12-03 10.42 (2).png', 'evidence']
		]);
		expect(r.note.mentions.map((m) => m.id).sort()).toEqual(shots.map((a) => a.id).sort());
	});

	it('a note of images only takes their names; a duplicate is mentioned, not stored twice', async () => {
		await addNoteWithImages(app, human, files, e.id, ev.id, { text: 'First' }, [png(1)]);
		const r = await addNoteWithImages(app, human, files, e.id, ev.id, { text: '  ' }, [png(1)]);
		expect(r.note.text).toBe('Screenshot 2026-12-03 10.42.png');
		expect(r.effects).toContain('An image was already here');
		expect(listArtifacts(app, e.id, { eventId: ev.id })).toHaveLength(1);
		expect(listNotes(app, e.id)).toHaveLength(2);
	});

	it('refuses what is not an image, and saves no note then', async () => {
		await expect(
			addNoteWithImages(app, human, files, e.id, ev.id, { text: 'x' }, [
				{ name: 'a.pdf', type: 'application/pdf', bytes: new Uint8Array([1]) }
			])
		).rejects.toThrow(ValidationError);
		expect(listNotes(app, e.id)).toEqual([]);
	});
});
