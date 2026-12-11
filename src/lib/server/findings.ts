import type { RequestEvent } from '@sveltejs/kit';
import { findingScaleOf } from '#lib/domain/engagements.ts';
import { ValidationError } from '#lib/domain/errors.ts';
import {
	acceptAllFindingGaps,
	acceptProposal,
	approveAllDrafts,
	fillFindingGap,
	reviewFindingGap,
	separateAdvice,
	approveFinding,
	approveFindings,
	rejectProposal,
	reopenFinding,
	saveAndApprove,
	saveDraft,
	unitCards,
	type FindingGap
} from '#lib/domain/findings.ts';
import { bulkMessage, reviewProposalItems } from '#lib/domain/proposals.ts';
import { listLimitations } from '#lib/domain/limitations.ts';
import { addFindingEvidence } from '#lib/domain/finding-evidence.ts';
import { mentionOptions, type Sufficiency } from '#lib/domain/execution.ts';
import { loadConfig } from './config';
import { appDatabase } from './db';
import { formFailure, uiActor } from './http';

/** Data every Findings tab needs: the unit cards and the engagement's finding scale. */
export function findingsData(engagementId: string) {
	const app = appDatabase();
	const cards = unitCards(app, engagementId).map((c) => ({
		...c,
		suspectedIssues: c.suspectedIssues.map((n) => ({ ...n, at: n.at.toISOString() })),
		notes: c.notes.map((n) => ({ ...n, at: n.at.toISOString() })),
		finding: c.finding && { ...c.finding, approvedAt: c.finding.approvedAt?.toISOString() ?? null }
	}));
	return {
		cards,
		scale: findingScaleOf(app, engagementId),
		// What the note of Add evidence can reference (#181), as in event notes.
		mentions: mentionOptions(app, engagementId),
		// For a Not verified finding to name (#162).
		limitations: listLimitations(app, engagementId).map((l) => ({
			id: l.id,
			refCode: l.refCode,
			text: l.text,
			reason: l.reason,
			proposed: l.proposed
		}))
	};
}

export const findingActions = {
	save: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		const unit = String(data.get('unit'));
		const values = {
			finding_value_id: String(data.get('finding_value_id') ?? ''),
			rationale: String(data.get('rationale') ?? ''),
			statement: String(data.get('statement') ?? ''),
			recommendation: String(data.get('recommendation') ?? ''),
			priority: String(data.get('priority') ?? ''),
			confidence: String(data.get('confidence') ?? ''),
			evidence: data.getAll('evidence').map(String).join(','),
			limitations: data.getAll('limitation').map(String).join(','),
			unit,
			action: 'save'
		};
		try {
			saveDraft(
				appDatabase(),
				uiActor(locals),
				String(params.e),
				unit,
				{
					findingValueId: values.finding_value_id || null,
					rationale: values.rationale || null,
					...(data.has('statement') ? { statement: values.statement || null } : {}),
					...(data.has('recommendation') ? { recommendation: values.recommendation || null } : {}),
					...(data.has('priority') ? { priority: values.priority || null } : {}),
					confidence: values.confidence || null,
					evidenceItemIds: data.getAll('evidence').map(String),
					limitationIds: data.getAll('limitation').map(String)
				},
				data.get('base_version') ? Number(data.get('base_version')) : undefined
			);
			return { success: 'Draft saved.', unit };
		} catch (e) {
			return formFailure(e, values);
		}
	},
	// Accept and approve, and Approve (#155): what the card shows is approved, its changes saved first.
	saveAndApprove: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		const unit = String(data.get('unit'));
		const values = {
			finding_value_id: String(data.get('finding_value_id') ?? ''),
			rationale: String(data.get('rationale') ?? ''),
			statement: String(data.get('statement') ?? ''),
			recommendation: String(data.get('recommendation') ?? ''),
			priority: String(data.get('priority') ?? ''),
			evidence: data.getAll('evidence').map(String).join(','),
			unit,
			action: 'approve'
		};
		try {
			saveAndApprove(
				appDatabase(),
				uiActor(locals),
				String(params.e),
				unit,
				{
					findingValueId: values.finding_value_id || null,
					rationale: values.rationale || null,
					...(data.has('statement') ? { statement: values.statement || null } : {}),
					...(data.has('recommendation') ? { recommendation: values.recommendation || null } : {}),
					...(data.has('priority') ? { priority: values.priority || null } : {}),
					evidenceItemIds: data.getAll('evidence').map(String),
					limitationIds: data.getAll('limitation').map(String)
				},
				data.get('base_version') ? Number(data.get('base_version')) : undefined
			);
			return { success: 'Approved. The finding is now a conclusion.' };
		} catch (e) {
			return formFailure(e, values);
		}
	},
	// Evidence the auditor adds while deciding a finding (#179).
	addEvidence: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		try {
			const files = await Promise.all(
				data
					.getAll('files')
					.filter((f): f is File => f instanceof File && f.size > 0)
					.map(async (f) => ({ name: f.name, type: f.type, bytes: new Uint8Array(await f.arrayBuffer()) }))
			);
			// References in the note (#181): planned evidence supports, documents are linked too.
			let mentions: { type?: string; id?: string }[] = [];
			try {
				const parsed = JSON.parse(String(data.get('mentions') ?? '[]'));
				if (Array.isArray(parsed)) mentions = parsed;
			} catch {
				mentions = [];
			}
			const mentioned = (type: string) =>
				mentions.filter((m) => m.type === type && m.id).map((m) => String(m.id));
			const r = await addFindingEvidence(
				appDatabase(),
				uiActor(locals),
				loadConfig().filesDir,
				String(params.e),
				String(data.get('unit')),
				{
					note: String(data.get('text') ?? ''),
					files,
					itemIds: data.getAll('item').map(String),
					mentionedItemIds: mentioned('evidence_item'),
					documentIds: mentioned('artifact'),
					mentions: mentions.filter((m) => m.type && m.id) as { type: string; id: string; label: string }[],
					// A meeting outside the plan (#182).
					meeting:
						data.get('meeting') === 'on'
							? {
									title: String(data.get('meeting_title') ?? ''),
									date: String(data.get('meeting_date') ?? ''),
									format: String(data.get('meeting_format') ?? 'interview'),
									participants: String(data.get('meeting_participants') ?? '') || null
								}
							: null,
					newItem: String(data.get('new_item') ?? ''),
					sufficiency: (['supports', 'partial', 'contradicts'].includes(String(data.get('sufficiency')))
						? String(data.get('sufficiency'))
						: 'supports') as Sufficiency
				}
			);
			const ids = [r.meeting?.registerCode, ...r.artifacts.map((a) => a.registerCode ?? a.displayName)]
				.filter(Boolean)
				.join(', ');
			return { success: `Added as evidence: ${ids}.` };
		} catch (e) {
			return formFailure(e);
		}
	},
	accept: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		try {
			acceptProposal(appDatabase(), uiActor(locals), String(params.e), String(data.get('id')));
			return { success: 'Proposal accepted as a draft.' };
		} catch (e) {
			return formFailure(e);
		}
	},
	reject: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		try {
			rejectProposal(appDatabase(), uiActor(locals), String(params.e), String(data.get('id')));
			return { success: 'Proposal rejected.' };
		} catch (e) {
			return formFailure(e);
		}
	},
	approve: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		try {
			approveFinding(
				appDatabase(),
				uiActor(locals),
				String(params.e),
				String(data.get('id')),
				Number(data.get('base_version'))
			);
			return { success: 'Approved. The finding is now a conclusion.' };
		} catch (e) {
			return formFailure(e);
		}
	},
	reopen: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		try {
			reopenFinding(appDatabase(), uiActor(locals), String(params.e), String(data.get('id')));
			return { success: 'Reopened as a draft.' };
		} catch (e) {
			return formFailure(e);
		}
	},
	// The selection bar on To approve (#151): the checked findings, as ids.
	approveSelected: async ({ request, locals, params }: RequestEvent) => {
		const ids = (await request.formData()).getAll('ids').map(String);
		try {
			const r = approveFindings(appDatabase(), uiActor(locals), String(params.e), ids, {
				acceptProposals: true
			});
			return { success: bulkMessage(r, 'accept', ['approved', '']) };
		} catch (e) {
			return formFailure(e);
		}
	},
	acceptSelected: async ({ request, locals, params }: RequestEvent) => {
		const ids = (await request.formData()).getAll('ids').map(String);
		try {
			const r = reviewProposalItems(
				appDatabase(),
				uiActor(locals),
				String(params.e),
				'finding',
				ids,
				'accept'
			);
			return { success: bulkMessage(r, 'accept', ['accepted as drafts', '']) };
		} catch (e) {
			return formFailure(e);
		}
	},
	// A gap in a finding, filled without reopening it (#194): the statement, or a Not verified one's limitations.
	fillGap: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		const id = String(data.get('id'));
		const gap = data.get('gap') === 'limitations' ? 'limitations' : 'statement';
		try {
			if (data.get('gap') === 'advice') {
				// The advice moved out of the statement, into the recommendation (#236).
				const f = separateAdvice(appDatabase(), uiActor(locals), String(params.e), id, {
					statement: String(data.get('statement') ?? ''),
					recommendation: String(data.get('recommendation') ?? '')
				});
				return { success: `${f.refCode}: advice moved to the recommendation.` };
			}
			const f = fillFindingGap(
				appDatabase(),
				uiActor(locals),
				String(params.e),
				id,
				gap === 'statement'
					? { statement: String(data.get('statement') ?? '') }
					: { limitationIds: data.getAll('limitation').map(String) }
			);
			return {
				success: `${f.refCode}: ${gap === 'statement' ? 'statement saved' : 'limitation named'}.`
			};
		} catch (e) {
			return formFailure(e);
		}
	},
	reviewGap: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		const verdict = data.get('verdict') === 'reject' ? 'reject' : 'accept';
		try {
			const f = reviewFindingGap(
				appDatabase(),
				uiActor(locals),
				String(params.e),
				String(data.get('id')),
				gapOf(data.get('gap')),
				verdict
			);
			return {
				success:
					verdict === 'reject' && data.get('gap') === 'statement'
						? `${f.refCode}: AI's draft discarded; no statement saved.`
						: `${f.refCode}: proposal ${verdict === 'accept' ? 'accepted' : 'rejected'}.`
			};
		} catch (e) {
			return formFailure(e);
		}
	},
	acceptAllGaps: async ({ request, locals, params }: RequestEvent) => {
		const data = await request.formData();
		const gap = gapOf(data.get('gap'));
		try {
			const n = acceptAllFindingGaps(appDatabase(), uiActor(locals), String(params.e), gap);
			if (!n) throw new ValidationError('Nothing proposed to accept.');
			const what = {
				statement: ['statement', 'statements'],
				limitations: ['limitation', 'limitations'],
				advice: ['separation of advice', 'separations of advice']
			}[gap];
			return { success: `${n} proposed ${what[n === 1 ? 0 : 1]} accepted.` };
		} catch (e) {
			return formFailure(e);
		}
	},
	approveAll: async ({ locals, params }: RequestEvent) => {
		try {
			const n = approveAllDrafts(appDatabase(), uiActor(locals), String(params.e));
			if (!n) throw new ValidationError('No drafts with a finding value to approve.');
			return { success: `${n} ${n === 1 ? 'draft' : 'drafts'} approved.` };
		} catch (e) {
			return formFailure(e);
		}
	}
};

/** The gap a form names (#194, #236). */
function gapOf(v: FormDataEntryValue | null): FindingGap {
	return v === 'limitations' ? 'limitations' : v === 'advice' ? 'advice' : 'statement';
}
