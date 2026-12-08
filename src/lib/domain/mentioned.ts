import type { AppDatabase } from '#lib/db/client.ts';
import {
	artifactDefinition,
	getArtifact,
	getEngagementArtifact,
	mentionedOf,
	receiveMentionedFile,
	receiveMentionedText,
	type Artifact,
	type UploadFile
} from './artifacts';
import { DuplicateFileError, ValidationError } from './errors';
import { noteDefinition, type Mention } from './execution';
import { sourceDefinition } from './library';
import { deleteEntity, readRow, updateEntity, type Actor } from './write';

/**
 * A mentioned document that turns out to be one already received (#185): the auditee sent it before
 * it was named, or under another name. The mentioned entry joins the received one: the notes that
 * mention it and the internal requirements taken from it point to the received document, which keeps
 * its file, ID and history; the mentioned entry is removed with a note saying where it went.
 */
export function joinMentionedDocument(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	mentionedId: string,
	receivedId: string
): Artifact {
	const m = mentionedOf(app, engagementId, mentionedId);
	const r = getEngagementArtifact(app, engagementId, receivedId);
	if (r.state !== 'received') throw new ValidationError('Choose a document that was received.');
	const notes = app.sqlite
		.prepare(
			`SELECT id, current_version, mentions FROM note
			 WHERE engagement_id = ? AND deleted = 0 AND mentions LIKE ?`
		)
		.all(engagementId, `%${m.id}%`) as { id: string; current_version: number; mentions: string }[];
	const sources = app.sqlite
		.prepare('SELECT id, current_version FROM source WHERE deleted = 0 AND artifact_id = ?')
		.all(m.id) as { id: string; current_version: number }[];
	const why = `Mentioned document ${m.displayName} received as ${r.displayName}`;
	app.sqlite.transaction(() => {
		for (const n of notes) {
			const before = JSON.parse(n.mentions || '[]') as Mention[];
			if (!before.some((x) => x.type === 'artifact' && x.id === m.id)) continue;
			const seen = new Set<string>();
			const mentions = before
				.map((x) => (x.type === 'artifact' && x.id === m.id ? { ...x, id: r.id, label: r.displayName } : x))
				.filter((x) => {
					const key = `${x.type}:${x.id}`;
					if (seen.has(key)) return false;
					seen.add(key);
					return true;
				});
			// A note that also mentions something since removed keeps its mentions rather than block the join.
			try {
				app.sqlite.transaction(() =>
					updateEntity(app, actor, noteDefinition, n.id, n.current_version, { mentions }, why)
				)();
			} catch (e) {
				if (!(e instanceof ValidationError)) throw e;
			}
		}
		for (const s of sources)
			updateEntity(app, actor, sourceDefinition, s.id, s.current_version, { artifact_id: r.id }, why);
		// What the mention said it was, when the received document does not say yet.
		if (m.kind && !r.kind) {
			const row = readRow(app, artifactDefinition, r.id)!;
			updateEntity(app, actor, artifactDefinition, r.id, Number(row.current_version), { kind: m.kind }, why);
		}
		deleteEntity(app, actor, artifactDefinition, m.id, m.version, `Received as ${r.displayName}`);
	})();
	return getArtifact(app, r.id);
}

export interface Received {
	artifact: Artifact;
	/** Set when the content was already in the engagement and the mention joined that document. */
	joined: boolean;
}

/** The file of a mentioned document; a file already in the engagement joins that document (#185). */
export async function receiveMentioned(
	app: AppDatabase,
	actor: Actor,
	filesDir: string,
	engagementId: string,
	id: string,
	file: UploadFile
): Promise<Received> {
	try {
		return {
			artifact: await receiveMentionedFile(app, actor, filesDir, engagementId, id, file),
			joined: false
		};
	} catch (e) {
		if (!(e instanceof DuplicateFileError)) throw e;
		return { artifact: joinMentionedDocument(app, actor, engagementId, id, e.existingId), joined: true };
	}
}

/** The text of a mentioned document; text already in the engagement joins that document (#185). */
export function receiveMentionedAsText(
	app: AppDatabase,
	actor: Actor,
	filesDir: string,
	engagementId: string,
	id: string,
	input: { text: string; receivedFrom?: string | null }
): Received {
	try {
		return { artifact: receiveMentionedText(app, actor, filesDir, engagementId, id, input), joined: false };
	} catch (e) {
		if (!(e instanceof DuplicateFileError)) throw e;
		return { artifact: joinMentionedDocument(app, actor, engagementId, id, e.existingId), joined: true };
	}
}

/** Received documents a mentioned one can join, newest first; reports the app made are not among them. */
export function joinCandidates(app: AppDatabase, engagementId: string): { id: string; label: string }[] {
	return (
		app.sqlite
			.prepare(
				`SELECT id, register_code, title, filename FROM artifact
				 WHERE engagement_id = ? AND deleted = 0 AND state = 'received' AND origin != 'generated'
				 ORDER BY created_at DESC`
			)
			.all(engagementId) as {
			id: string;
			register_code: string | null;
			title: string | null;
			filename: string | null;
		}[]
	).map((a) => ({
		id: a.id,
		label: [a.register_code, a.title || a.filename || 'Untitled document'].filter(Boolean).join(' ')
	}));
}
