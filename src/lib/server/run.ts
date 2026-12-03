import type { RequestEvent } from '@sveltejs/kit';
import { receiveMentionedFile, receiveMentionedText, uploadArtifacts } from '#lib/domain/artifacts.ts';
import { ValidationError } from '#lib/domain/errors.ts';
import { addEvidenceAndLink, linkToMany } from '#lib/domain/evidence-review.ts';
import {
	acceptAllLinks,
	confirmLink,
	editLink,
	listLinks,
	removeLink,
	type Sufficiency
} from '#lib/domain/execution.ts';
import { bulkMessage, reviewProposalItems } from '#lib/domain/proposals.ts';
import { listEvents, listEvidence } from '#lib/domain/planning.ts';
import { appDatabase } from './db';
import { loadConfig } from './config';
import { formFailure, formValues, uiActor } from './http';

/** Accept or reject the selected proposed evidence links, each through its own rules. */
async function selectedLinks(
	request: Request,
	locals: App.Locals,
	params: RequestEvent['params'],
	verdict: 'accept' | 'reject'
) {
	const ids = (await request.formData()).getAll('ids').map(String);
	try {
		const r = reviewProposalItems(appDatabase(), uiActor(locals), String(params.e), 'link', ids, verdict);
		return { success: bulkMessage(r, verdict) };
	} catch (e) {
		return formFailure(e);
	}
}

/** Form actions for linking artifacts to planned evidence, shared by the event screen and the Inbox. */
export const linkActions = {
	// One artifact to several planned evidence items at once (#126).
	link: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		const values = formValues(data, ['artifact', 'locator', 'excerpt', 'sufficiency']);
		const ids = data.getAll('evidence').map(String).filter(Boolean);
		try {
			const r = linkToMany(appDatabase(), uiActor(locals), String(params.e), values.artifact!, ids, {
				locator: values.locator || null,
				excerpt: values.excerpt || null,
				sufficiency: (values.sufficiency || 'supports') as Sufficiency
			});
			return {
				success:
					r.linked === 1
						? 'Linked. The evidence is marked received.'
						: `Linked to ${r.linked} planned evidence items; they are marked received.`
			};
		} catch (e) {
			return formFailure(e, { ...values, action: 'link' });
		}
	},
	// Nothing fits (#126): add planned evidence to the event and link the artifact to it.
	linkNew: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		const values = formValues(data, ['artifact', 'event', 'text', 'locator', 'excerpt', 'sufficiency']);
		try {
			const x = addEvidenceAndLink(
				appDatabase(),
				uiActor(locals),
				String(params.e),
				values.event || String(params.event ?? ''),
				values.artifact!,
				{ text: values.text ?? '', requirement_ids: data.getAll('requirement').map(String) },
				{
					locator: values.locator || null,
					excerpt: values.excerpt || null,
					sufficiency: (values.sufficiency || 'supports') as Sufficiency
				}
			);
			return { success: `${x.refCode} added and linked.` };
		} catch (e) {
			return formFailure(e, { ...values, action: 'linkNew' });
		}
	},
	// Change a link's sufficiency, where and excerpt (#141); a proposed one may be accepted with it.
	editLink: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		const values = formValues(data, ['locator', 'excerpt', 'sufficiency']);
		try {
			const l = editLink(
				appDatabase(),
				uiActor(locals),
				String(params.e),
				String(data.get('id')),
				Number(data.get('base_version')),
				{
					locator: values.locator || null,
					excerpt: values.excerpt || null,
					sufficiency: (values.sufficiency || 'supports') as Sufficiency
				},
				{ accept: data.get('accept') === 'true' }
			);
			return {
				success: l.status === 'confirmed' ? 'Link saved.' : 'Proposed link saved; it still waits for review.'
			};
		} catch (e) {
			return formFailure(e, { ...values, action: 'editLink' });
		}
	},
	confirmLink: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		try {
			confirmLink(appDatabase(), uiActor(locals), String(params.e), String(data.get('id')));
			return { success: 'Link accepted.' };
		} catch (e) {
			return formFailure(e);
		}
	},
	removeLink: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		try {
			removeLink(appDatabase(), uiActor(locals), String(params.e), String(data.get('id')));
			return { success: data.get('proposed') === 'true' ? 'Proposed link rejected.' : 'Link removed.' };
		} catch (e) {
			return formFailure(e);
		}
	},
	acceptSelectedLinks: async ({ request, locals, params }: RequestEvent) =>
		selectedLinks(request, locals, params, 'accept'),
	rejectSelectedLinks: async ({ request, locals, params }: RequestEvent) =>
		selectedLinks(request, locals, params, 'reject'),
	acceptAllLinks: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		try {
			const n = acceptAllLinks(
				appDatabase(),
				uiActor(locals),
				String(params.e),
				data.get('event') ? { eventId: String(data.get('event')) } : {}
			);
			return { success: `${n} proposed ${n === 1 ? 'link' : 'links'} accepted.` };
		} catch (e) {
			return formFailure(e);
		}
	}
};

/** Upload files or a photo taken on the phone, attached to an event. */
export async function captureAction({ request, locals, params }: RequestEvent) {
	const data = await request.formData();
	const files = data.getAll('files').filter((f): f is File => f instanceof File && f.size > 0);
	if (!files.length) return formFailure(new ValidationError('Choose a file or take a photo.'));
	try {
		const results = await uploadArtifacts(
			appDatabase(),
			uiActor(locals),
			loadConfig().filesDir,
			String(params.e),
			await Promise.all(
				files.map(async (f) => ({
					name: f.name || 'photo.jpg',
					type: f.type,
					bytes: new Uint8Array(await f.arrayBuffer())
				}))
			),
			{ eventId: params.event ? String(params.event) : null }
		);
		const added = results.filter((r) => r.artifact).length;
		const dup = results
			.filter((r) => r.duplicateOf)
			.map((r) => `${r.filename} is already here as ${r.duplicateOf!.displayName}.`);
		return {
			success: `${added} ${added === 1 ? 'file' : 'files'} added.${dup.length ? ` ${dup.join(' ')}` : ''}`
		};
	} catch (e) {
		return formFailure(e);
	}
}

/**
 * What the evidence picker (#126) offers: every accepted planned evidence item with its event, the
 * events with their requirements (for adding an item), and which items each artifact is linked to.
 */
export function pickerData(engagementId: string) {
	const app = appDatabase();
	const events = listEvents(app, engagementId).filter((ev) => !ev.proposed);
	const byId = new Map(events.map((ev) => [ev.id, ev]));
	const linked: Record<string, string[]> = {};
	for (const l of listLinks(app, engagementId)) (linked[l.artifactId] ??= []).push(l.evidenceItemId);
	return {
		items: listEvidence(app, engagementId)
			.filter((x) => !x.proposed && byId.has(x.eventId))
			.map((x) => ({
				id: x.id,
				ref: x.refCode,
				text: x.text,
				eventId: x.eventId,
				status: x.status,
				requirements: x.requirementRefs,
				internal: x.internalRefs
			})),
		events: events.map((ev) => ({
			id: ev.id,
			title: ev.title,
			date: ev.date,
			requirements: ev.requirements.map((r) => ({ id: r.id, ref: r.refCode }))
		})),
		linked
	};
}

/** A mentioned document arrives (#137): its file or its text, shared by the event screen and Set-up. */
export const receiveActions = {
	receiveFile: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		const f = data.get('file');
		try {
			if (!(f instanceof File) || !f.size)
				throw new ValidationError('Choose the file.', { file: 'Required' });
			const a = await receiveMentionedFile(
				appDatabase(),
				uiActor(locals),
				loadConfig().filesDir,
				String(params.e),
				String(data.get('id')),
				{
					name: f.name,
					type: f.type,
					bytes: new Uint8Array(await f.arrayBuffer())
				}
			);
			return { success: `${a.displayName} received. Link it to the planned evidence it shows.` };
		} catch (e) {
			return formFailure(e);
		}
	},
	receiveText: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		const values = formValues(data, ['text', 'received_from']);
		try {
			const a = receiveMentionedText(
				appDatabase(),
				uiActor(locals),
				loadConfig().filesDir,
				String(params.e),
				String(data.get('id')),
				{
					text: values.text ?? '',
					receivedFrom: values.received_from || null
				}
			);
			return { success: `${a.displayName} received as text. Link it to the planned evidence it shows.` };
		} catch (e) {
			return formFailure(e, { ...values, action: 'receiveText' });
		}
	}
};
