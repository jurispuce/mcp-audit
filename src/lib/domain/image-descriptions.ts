import { readFileSync } from 'node:fs';
import type { AppDatabase } from '#lib/db/client.ts';
import {
	artifactDefinition,
	filePath,
	getEngagementArtifact,
	listArtifacts,
	type Artifact
} from './artifacts';
import { ValidationError } from './errors';
import { getUser } from './users';
import { updateEntity, type Actor } from './write';

/**
 * Screenshots and photos as evidence (#119). An image has no text to extract, so nothing could read
 * it: a model that can see images describes it, and the description becomes the image's text, so
 * search, get_artifact_text, evidence links and the other actions can use it. The description says it
 * was written by AI and is to be checked against the image; a person can correct it. Writing it is a
 * versioned change of the artifact (its text status), so the history says who described it.
 */

/** Image formats models through the gateway take. */
export const DESCRIBABLE = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export function isDescribableImage(a: Pick<Artifact, 'mimeType' | 'fileHash'>): boolean {
	return !!a.fileHash && (DESCRIBABLE as readonly string[]).includes((a.mimeType ?? '').toLowerCase());
}

/** Received images of the engagement (or of one event) a model can describe, described or not. */
export function describableImages(
	app: AppDatabase,
	engagementId: string,
	options: { eventId?: string } = {}
): Artifact[] {
	return listArtifacts(app, engagementId, options).filter(
		(a) => a.state === 'received' && !a.replacedBy && isDescribableImage(a)
	);
}

/** Received images of the engagement (or of one event) that have no description yet. */
export function imagesToDescribe(
	app: AppDatabase,
	engagementId: string,
	options: { eventId?: string } = {}
): Artifact[] {
	return listArtifacts(app, engagementId, options).filter(
		(a) => a.state === 'received' && !a.replacedBy && isDescribableImage(a) && a.textStatus !== 'extracted'
	);
}

/** The image as a data URL, for a model; refused when it is not an image or too large to send. */
export function imageDataUrl(
	filesDir: string,
	a: Artifact
): { url: string; mimeType: string; base64: string } {
	if (!isDescribableImage(a))
		throw new ValidationError(`${a.displayName} is not a PNG, JPEG, WebP or GIF image.`);
	if ((a.size ?? 0) > MAX_IMAGE_BYTES)
		throw new ValidationError(`${a.displayName} is larger than 10 MB; describe it by hand.`);
	const base64 = Buffer.from(readFileSync(filePath(filesDir, a.fileHash!))).toString('base64');
	const mimeType = a.mimeType!.toLowerCase();
	return { url: `data:${mimeType};base64,${base64}`, mimeType, base64 };
}

/** What a model is asked when describing an image as evidence. */
export const DESCRIBE_PROMPT = `Describe this image for an auditor who will use it as evidence. It was given by an auditee during an audit.
Say what it is (for example a screenshot of a settings page, a scanner report, a photo of a server room), which system or product it shows, and the facts it shows: settings and their values, names, counts, dates and times, versions, statuses, findings with their severity. Copy short texts exactly as they appear.
Say only what the image shows. Do not judge compliance, do not guess what is outside the image, and say "not legible" where text cannot be read.
Answer in plain text: one line saying what it is, then the facts as short lines.`;

/** Store a description as the image's text. Written by an agent or a person, who is named in it. */
export function describeImage(
	app: AppDatabase,
	actor: Actor,
	engagementId: string,
	artifactId: string,
	description: string,
	now = new Date()
): Artifact {
	const a = getEngagementArtifact(app, engagementId, artifactId);
	if (!isDescribableImage(a)) throw new ValidationError(`${a.displayName} is not an image.`);
	const body = description.trim();
	if (!body) throw new ValidationError('Write what the image shows.', { description: 'Required' });
	if (body.length > 20_000) throw new ValidationError('Keep the description under 20,000 characters.');
	const who = getUser(app, actor.userId).name;
	const date = now.toISOString().slice(0, 10);
	const header = actor.agent
		? `[Image described by ${actor.agent} on behalf of ${who}, ${date}. Written by AI: check it against the image.]`
		: `[Image described by ${who}, ${date}.]`;
	updateEntity(
		app,
		actor,
		artifactDefinition,
		a.id,
		a.version,
		{ description: `${header}\n\n${body}` },
		a.description ? 'Description changed' : 'Image described'
	);
	return getEngagementArtifact(app, engagementId, artifactId);
}

/** The description of an image, without its header, for editing; null when it has none. */
export function imageDescription(a: Pick<Artifact, 'description'>): string | null {
	return a.description ? a.description.replace(/^\[Image described by [^\]]*\]\s*/, '') : null;
}
