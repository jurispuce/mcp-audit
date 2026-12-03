import type { AppDatabase } from '#lib/db/client.ts';
import { uploadArtifacts, type UploadFile } from './artifacts';
import { ValidationError } from './errors';
import { addNote, type Mention, type NoteInput, type NoteResult } from './execution';
import type { Actor } from './write';

/**
 * Images pasted into a note on the event screen (#124): each is stored as evidence captured at the
 * event, through the same upload as files (size and type checks, a duplicate found by its hash), and the
 * note mentions it. A note may hold only images; its text is then their names.
 */

export const PASTE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;

export async function addNoteWithImages(
	app: AppDatabase,
	actor: Actor,
	filesDir: string,
	engagementId: string,
	eventId: string,
	input: NoteInput,
	images: UploadFile[]
): Promise<NoteResult & { images: number }> {
	if (!images.length) return { ...addNote(app, actor, engagementId, eventId, input), images: 0 };
	const wrong = images.filter((f) => !(PASTE_TYPES as readonly string[]).includes(f.type));
	if (wrong.length)
		throw new ValidationError(
			`Paste PNG, JPEG, WebP or GIF images: ${wrong.map((f) => f.name).join(', ')} is not one.`
		);
	const results = await uploadArtifacts(app, actor, filesDir, engagementId, images, {
		eventId,
		kind: 'evidence'
	});
	const failed = results.filter((r) => r.error);
	if (failed.length) throw new ValidationError(failed.map((r) => `${r.filename}: ${r.error}`).join(' '));
	const pasted: Mention[] = results.map((r) => {
		const a = (r.artifact ?? r.duplicateOf)!;
		return { type: 'artifact', id: a.id, label: a.displayName };
	});
	const text = input.text.trim() || pasted.map((m) => m.label).join(', ');
	const r = addNote(app, actor, engagementId, eventId, {
		...input,
		text,
		mentions: [...(input.mentions ?? []), ...pasted]
	});
	const again = results.filter((x) => x.duplicateOf).length;
	return {
		...r,
		effects: again
			? [...r.effects, `${again === 1 ? 'An image was' : `${again} images were`} already here`]
			: r.effects,
		images: pasted.length
	};
}
