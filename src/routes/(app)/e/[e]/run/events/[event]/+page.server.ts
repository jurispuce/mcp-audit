import { describableImages, imageDescription, imagesToDescribe } from '#lib/domain/image-descriptions.ts';
import { error } from '@sveltejs/kit';
import { listArtifacts } from '#lib/domain/artifacts.ts';
import { NotFoundError } from '#lib/domain/errors.ts';
import {
	closeNote,
	editNote,
	reopenNote,
	RESOLUTION_LABELS,
	type NoteResolution,
	listLinks,
	listNotes,
	mentionOptions,
	removeNote,
	setEventHeld,
	type Mention,
	type NoteType
} from '#lib/domain/execution.ts';
import {
	EVIDENCE_STATUSES,
	getEvent,
	listEvents,
	listEvidence,
	STATUS_LABELS,
	updateEvidence
} from '#lib/domain/planning.ts';
import { bulkMessage, reviewProposalItems } from '#lib/domain/proposals.ts';
import { addNoteWithImages } from '#lib/domain/note-images.ts';
import { appDatabase } from '#lib/server/db.ts';
import { formFailure, formValues, uiActor } from '#lib/server/http.ts';
import {
	captureAction,
	earlierVersions,
	linkActions,
	pickerData,
	receiveActions,
	versionActions
} from '#lib/server/run.ts';
import {
	acceptEventProposals,
	acceptRewrite,
	markNotNeeded,
	notNeededPreviews,
	rejectRewrite
} from '#lib/domain/evidence-review.ts';
import { buildPostEventReport, exportPostEventReport, type ReportFormat } from '#lib/domain/reports.ts';
import { markdownToHtml } from '#lib/reports/render.ts';
import { loadConfig } from '#lib/server/config.ts';
import { joinCandidates } from '#lib/domain/mentioned.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = ({ params }) => {
	const app = appDatabase();
	try {
		const event = getEvent(app, params.e, params.event);
		return {
			event,
			evidence: listEvidence(app, params.e, { eventId: event.id }).filter((x) => !x.proposed),
			notes: listNotes(app, params.e, { eventId: event.id }).map((n) => ({ ...n, at: n.at.toISOString() })),
			artifacts: listArtifacts(app, params.e, { eventId: event.id }).map((a) => ({
				id: a.id,
				title: a.displayName,
				registerCode: a.registerCode,
				filename: a.filename,
				kind: a.kind,
				state: a.state,
				mimeType: a.mimeType,
				textStatus: a.textStatus,
				// What an image shows, once described (#119).
				description: imageDescription(a)
			})),
			earlier: earlierVersions(params.e),
			// What a mentioned document can turn out to be (#185).
			received: joinCandidates(app, params.e),
			imagesToDescribe: imagesToDescribe(app, params.e, { eventId: event.id }).length,
			images: describableImages(app, params.e, { eventId: event.id }).length,
			links: listLinks(app, params.e, { eventId: event.id }),
			notNeeded: notNeededPreviews(app, params.e, event.id),
			picker: pickerData(params.e),
			otherEvents: listEvents(app, params.e)
				.filter((x) => x.id !== event.id && !x.proposed)
				.map((x) => ({ id: x.id, title: x.title, date: x.date })),
			mentions: mentionOptions(app, params.e, event.id),
			statuses: EVIDENCE_STATUSES.map((s) => [s, STATUS_LABELS[s]] as [string, string]),
			report: (() => {
				const r = buildPostEventReport(app, params.e, event.id);
				return { html: markdownToHtml(r.markdown), language: r.language, translated: r.translated };
			})()
		};
	} catch (e) {
		if (e instanceof NotFoundError) error(404, { message: 'Event not found' });
		throw e;
	}
};

export const actions: Actions = {
	...linkActions,
	...receiveActions,
	...versionActions,
	capture: captureAction,
	held: async ({ request, locals, params }) => {
		const held = (await request.formData()).get('held') === 'true';
		try {
			setEventHeld(appDatabase(), uiActor(locals), params.e, params.event, held);
			return { success: held ? 'Event marked held.' : 'Event marked planned again.' };
		} catch (e) {
			return formFailure(e);
		}
	},
	status: async ({ request, locals, params }) => {
		const data = await request.formData();
		const values = formValues(data, ['status', 'promised_by', 'promised_due', 'closed_reason']);
		try {
			updateEvidence(
				appDatabase(),
				uiActor(locals),
				params.e,
				String(data.get('id')),
				Number(data.get('base_version')),
				{
					status: values.status,
					...(values.status === 'promised'
						? { promised_by: values.promised_by || null, promised_due: values.promised_due || null }
						: {}),
					...(values.status === 'missing' ? { closed_reason: values.closed_reason || null } : {})
				}
			);
			return { success: 'Evidence updated.' };
		} catch (e) {
			return formFailure(e);
		}
	},
	// Proposed links and proposed statuses together (#128); selected ids of statuses start with "item:".
	acceptAll: async ({ locals, params }) => {
		try {
			const r = acceptEventProposals(appDatabase(), uiActor(locals), params.e, params.event);
			const parts = [
				r.links ? `${r.links} ${r.links === 1 ? 'link' : 'links'}` : '',
				r.statuses ? `${r.statuses} ${r.statuses === 1 ? 'status' : 'statuses'}` : ''
			].filter(Boolean);
			return { success: `${parts.join(' and ') || 'Nothing'} accepted.` };
		} catch (e) {
			return formFailure(e);
		}
	},
	acceptSelected: async ({ request, locals, params }) => selected(request, locals, params.e, 'accept'),
	rejectSelected: async ({ request, locals, params }) => selected(request, locals, params.e, 'reject'),
	notNeeded: async ({ request, locals, params }) => {
		const data = await request.formData();
		const values = formValues(data, ['reason', 'note']);
		try {
			const r = markNotNeeded(appDatabase(), uiActor(locals), params.e, String(data.get('id')), {
				reason: values.reason,
				note: data.get('add_note') === 'on' ? values.note : null
			});
			return {
				success: `Planned evidence marked not needed${r.linksRemoved ? ` with its ${r.linksRemoved === 1 ? 'link' : `${r.linksRemoved} links`}` : ''}${r.note ? '; the note is added' : ''}.`
			};
		} catch (e) {
			return formFailure(e);
		}
	},
	acceptRewrite: async ({ request, locals, params }) => {
		const data = await request.formData();
		try {
			const r = acceptRewrite(appDatabase(), uiActor(locals), params.e, String(data.get('id')));
			return {
				success: r.notNeeded
					? `Planned evidence marked not needed${r.notNeeded.note ? '; the note is added' : ''}.`
					: 'Rewrite accepted.'
			};
		} catch (e) {
			return formFailure(e);
		}
	},
	rejectRewrite: async ({ request, locals, params }) => {
		const data = await request.formData();
		try {
			rejectRewrite(appDatabase(), uiActor(locals), params.e, String(data.get('id')));
			return { success: 'Proposal rejected.' };
		} catch (e) {
			return formFailure(e);
		}
	},
	note: async ({ request, locals, params }) => {
		const data = await request.formData();
		const text = String(data.get('text') ?? '');
		let mentions = parseMentionField(data.get('mentions'));
		// Keep only mentions whose label is still in the text.
		mentions = mentions.filter((m) => text.includes(`@${m.label}`));
		// Images pasted into the note (#124) are stored as evidence captured at this event.
		const images = data.getAll('images').filter((f): f is File => f instanceof File && f.size > 0);
		try {
			const { effects } = await addNoteWithImages(
				appDatabase(),
				uiActor(locals),
				loadConfig().filesDir,
				params.e,
				params.event,
				{ type: String(data.get('type') || 'note') as NoteType, text, mentions },
				await Promise.all(
					images.map(async (f) => ({
						name: f.name,
						type: f.type,
						bytes: new Uint8Array(await f.arrayBuffer())
					}))
				)
			);
			return {
				success: effects.length ? `Note saved. ${effects.join('. ')}.` : 'Note saved.',
				noteSaved: true
			};
		} catch (e) {
			return formFailure(e, { text, action: 'note' });
		}
	},
	report: async ({ request, locals, params }) => {
		const format = ((await request.formData()).get('format') === 'pdf' ? 'pdf' : 'docx') as ReportFormat;
		try {
			const a = await exportPostEventReport(
				appDatabase(),
				uiActor(locals),
				loadConfig().filesDir,
				params.e,
				params.event,
				format
			);
			return { success: `${a.filename} is ready.`, exported: { id: a.id, filename: a.filename } };
		} catch (e) {
			return formFailure(e);
		}
	},
	editNote: async ({ request, locals, params }) => {
		const data = await request.formData();
		const values = formValues(data, ['text', 'type', 'promised_by', 'due']);
		try {
			editNote(
				appDatabase(),
				uiActor(locals),
				params.e,
				String(data.get('id')),
				Number(data.get('base_version')),
				{
					text: values.text ?? '',
					type: (values.type || 'note') as NoteType,
					...(values.type === 'promise'
						? { promisedBy: values.promised_by || null, due: values.due || null }
						: {})
				}
			);
			return { success: 'Note saved.' };
		} catch (e) {
			return formFailure(e, { ...values, action: 'editNote' });
		}
	},
	closeNote: async ({ request, locals, params }) => {
		const data = await request.formData();
		const resolution = String(data.get('resolution')) as NoteResolution;
		try {
			const n = closeNote(
				appDatabase(),
				uiActor(locals),
				params.e,
				String(data.get('id')),
				resolution,
				String(data.get('reason') ?? '')
			);
			return {
				success: `${n.type === 'issue' ? 'Suspected issue' : 'Promise'} marked ${RESOLUTION_LABELS[resolution].toLowerCase()}.`
			};
		} catch (e) {
			return formFailure(e, { action: 'closeNote' });
		}
	},
	reopenNote: async ({ request, locals, params }) => {
		const data = await request.formData();
		try {
			reopenNote(appDatabase(), uiActor(locals), params.e, String(data.get('id')));
			return { success: 'Note reopened.' };
		} catch (e) {
			return formFailure(e);
		}
	},
	removeNote: async ({ request, locals, params }) => {
		const data = await request.formData();
		try {
			removeNote(appDatabase(), uiActor(locals), params.e, String(data.get('id')));
			return { success: 'Note removed.' };
		} catch (e) {
			return formFailure(e);
		}
	}
};

async function selected(
	request: Request,
	locals: App.Locals,
	engagementId: string,
	verdict: 'accept' | 'reject'
) {
	const ids = (await request.formData()).getAll('ids').map(String);
	try {
		const app = appDatabase();
		const actor = uiActor(locals);
		const items = ids.filter((i) => i.startsWith('item:')).map((i) => i.slice(5));
		const links = ids.filter((i) => !i.startsWith('item:'));
		const done = { done: 0, skipped: [] as { id: string; reason: string }[] };
		for (const [type, list] of [
			['link', links],
			['evidence_change', items]
		] as const)
			if (list.length) {
				const r = reviewProposalItems(app, actor, engagementId, type, list, verdict);
				done.done += r.done;
				done.skipped.push(...r.skipped);
			}
		if (!ids.length) reviewProposalItems(app, actor, engagementId, 'link', [], verdict);
		return { success: bulkMessage(done, verdict) };
	} catch (e) {
		return formFailure(e);
	}
}

function parseMentionField(v: FormDataEntryValue | null): Mention[] {
	try {
		const list = JSON.parse(String(v || '[]'));
		return Array.isArray(list) ? (list as Mention[]) : [];
	} catch {
		return [];
	}
}
