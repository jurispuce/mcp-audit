import { randomUUID } from 'node:crypto';
import type { AppDatabase } from '#lib/db/client.ts';
import { AI_ACTIONS, isAiAction, resolveModel, type AiAction } from './ai-settings';
import { findingScaleOf, getEngagement } from './engagements';
import { saveDraft, unitCard } from './findings';
import { ForbiddenError, NotFoundError, ValidationError } from './errors';
import { isHuman } from './guards';
import { getSourceByCode, listSources } from './library';
import { assertLibraryDocument } from './library-documents';
import { getEngagementArtifact } from './artifacts';
import { getEvent, listEvidence } from './planning';
import { listAssessmentUnits } from './selection';
import { isAdmin } from './users';
import type { Actor } from './write';

/**
 * In-app AI jobs: the record of each button press, its progress and outcome. The agent loop itself
 * lives in src/lib/ai/runner.ts; this module owns the `ai_job` table and the rules for starting one.
 */

export type JobStatus = 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface JobStep {
	at: string;
	kind: 'model' | 'tool' | 'info';
	text: string;
	ok?: boolean;
}

/** The report fields Draft the report basis writes (#230); the verdict and conclusion have their own run. */
export const BASIS_DRAFTS = [
	'objective',
	'exclusions',
	'independence',
	'method',
	'distribution',
	'classification'
] as const;

export interface JobContext {
	engagement_id?: string;
	event_id?: string;
	/** process_files (#139): where follow-up evidence for new internal requirements goes, when chosen. */
	followup_event_id?: string;
	/** clarify_evidence (#121): the planned evidence item to clarify. */
	evidence_item_id?: string;
	artifact_id?: string;
	unit_id?: string;
	/** Propose findings for the engagement (#168): the units of one batch, set by the runner, comma-separated. */
	unit_ids?: string;
	/** propose_findings for one unit (#151): the value the auditor chose, whose rationale AI rewords. */
	value_code?: string;
	value_label?: string;
	document_id?: string;
	source_code?: string;
	source_title?: string;
	from_source?: string;
	to_source?: string;
	/** extract_internal on a new version: the sections with no internal requirement yet. */
	sections?: string;
	/** library_extract (#108): the keys of the source's roles to import, comma-separated. */
	roles?: string;
	/** library_roles (#112): what the auditor asks the run to look for. */
	hint?: string;
	/** assess_evidence (#198): the documents the auditor just added, comma-separated. */
	artifact_ids?: string;
	/** write_report_basis (#230): the report fields to draft, comma-separated; the unwritten ones if none. */
	fields?: string;
	/** complete_findings (#194): what the findings lack, statement or limitations. */
	gap?: string;
	/** propose_findings and complete_findings on the requirements the auditor selected (#201), comma-separated. */
	units?: string;
	/**
	 * propose_findings as a redraft (#206): the selected units' findings, approved ones too, drafted again
	 * from all their evidence, including what was added after fieldwork. "1" when set.
	 */
	redraft?: string;
	/** What the auditor asks of this one run, in their words (#212, #237): any action. */
	instructions?: string;
}

export interface Job {
	id: string;
	action: AiAction;
	label: string;
	engagementId: string | null;
	userId: string;
	userName: string;
	model: string;
	status: JobStatus;
	context: JobContext;
	steps: JobStep[];
	summary: string | null;
	error: string | null;
	cancelRequested: boolean;
	createdAt: Date;
	finishedAt: Date | null;
}

type JobRow = Record<string, unknown>;

function parse<T>(value: unknown, fallback: T): T {
	if (typeof value !== 'string') return (value as T) ?? fallback;
	try {
		return JSON.parse(value) as T;
	} catch {
		return fallback;
	}
}

function toJob(r: JobRow): Job {
	const action = String(r.action) as AiAction;
	return {
		id: String(r.id),
		action,
		label: AI_ACTIONS[action]?.label ?? action,
		engagementId: (r.engagement_id as string | null) ?? null,
		userId: String(r.user_id),
		userName: String(r.user_name ?? r.user_id),
		model: String(r.model),
		status: r.status as JobStatus,
		context: parse<JobContext>(r.context, {}),
		steps: parse<JobStep[]>(r.steps, []),
		summary: (r.summary as string | null) ?? null,
		error: (r.error as string | null) ?? null,
		cancelRequested: Number(r.cancel_requested) === 1,
		createdAt: new Date(Number(r.created_at)),
		finishedAt: r.finished_at == null ? null : new Date(Number(r.finished_at))
	};
}

const SELECT = `SELECT j.*, u.name AS user_name FROM ai_job j LEFT JOIN "user" u ON u.id = j.user_id`;

export function getJob(app: AppDatabase, id: string): Job {
	const row = app.sqlite.prepare(`${SELECT} WHERE j.id = ?`).get(id) as JobRow | undefined;
	if (!row) throw new NotFoundError('AI job not found');
	return toJob(row);
}

/** Jobs of an engagement, or of the library when `engagementId` is null; newest first. */
export function listJobs(
	app: AppDatabase,
	scope: { engagementId: string | null },
	opts: { action?: AiAction; limit?: number } = {}
): Job[] {
	const where = [scope.engagementId ? 'j.engagement_id = ?' : 'j.engagement_id IS NULL'];
	const args: unknown[] = scope.engagementId ? [scope.engagementId] : [];
	if (opts.action) {
		where.push('j.action = ?');
		args.push(opts.action);
	}
	args.push(opts.limit ?? 20);
	return (
		app.sqlite
			.prepare(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY j.created_at DESC LIMIT ?`)
			.all(...args) as JobRow[]
	).map(toJob);
}

function str(v: unknown): string | undefined {
	return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

/**
 * The roles chosen for an extraction (#108): keys of the roles found for the source being imported
 * (by its code, else the source made from the document). Returned comma-separated, in source order.
 */
function chosenRoles(app: AppDatabase, ctx: JobContext, input: string): string {
	const wanted = new Set(
		input
			.split(',')
			.map((k) => k.trim().toLowerCase())
			.filter(Boolean)
	);
	const source =
		(ctx.source_code ? getSourceByCode(app, ctx.source_code) : null) ??
		listSources(app, { includeProposed: true }).find((s) => s.documentId === ctx.document_id) ??
		null;
	const known = source?.roles ?? [];
	const unknown = [...wanted].filter((k) => !known.some((r) => r.key === k));
	if (!known.length || unknown.length)
		throw new ValidationError(
			known.length
				? `Unknown role ${unknown.join(', ')}. Choose among the roles found for the source.`
				: 'Find the roles first: no roles are recorded for this source yet.'
		);
	return known
		.filter((r) => wanted.has(r.key))
		.map((r) => r.key)
		.join(',');
}

/** Check what an action needs to know and return only those fields. */
function validContext(app: AppDatabase, action: AiAction, input: Record<string, unknown>): JobContext {
	const ctx: JobContext = {};
	if (AI_ACTIONS[action].scope === 'engagement') {
		const id = str(input.engagement_id);
		if (!id) throw new ValidationError('An engagement is required.');
		ctx.engagement_id = getEngagement(app, id).id;
	}
	switch (action) {
		case 'process_event': {
			const ev = str(input.event_id);
			if (!ev) throw new ValidationError('Choose the event to process.');
			ctx.event_id = getEvent(app, ctx.engagement_id!, ev).id;
			break;
		}
		// The event screen describes its own images and then links them (#124); else all of them.
		case 'describe_images': {
			const ev = str(input.event_id);
			if (ev) ctx.event_id = getEvent(app, ctx.engagement_id!, ev).id;
			if (str(input.artifact_id)) ctx.artifact_id = str(input.artifact_id);
			break;
		}
		case 'process_files': {
			// One file from Run, Inbox (#160), with its event when it has one; or all files of an event.
			const file = str(input.artifact_id);
			if (file) {
				const a = getEngagementArtifact(app, ctx.engagement_id!, file);
				ctx.artifact_id = a.id;
				if (a.eventId) ctx.event_id = a.eventId;
			}
			const ev = str(input.event_id);
			if (!ev && !file) throw new ValidationError('Choose the event whose files to process.');
			if (ev) ctx.event_id = getEvent(app, ctx.engagement_id!, ev).id;
			const f = str(input.followup_event_id);
			if (f) ctx.followup_event_id = getEvent(app, ctx.engagement_id!, f).id;
			break;
		}
		case 'clarify_evidence': {
			const id = str(input.evidence_item_id);
			const item = id ? listEvidence(app, ctx.engagement_id!).find((x) => x.id === id) : null;
			if (!item) throw new ValidationError('Choose the planned evidence to clarify.');
			ctx.evidence_item_id = item.id;
			ctx.event_id = item.eventId;
			break;
		}
		case 'extract_internal':
			if (str(input.artifact_id)) ctx.artifact_id = str(input.artifact_id);
			// Section numbers only: they go into the model's task text.
			if (ctx.artifact_id && str(input.sections))
				ctx.sections = str(input.sections)!
					.split(',')
					.map((x) => x.trim())
					.filter((x) => /^(?:\d{1,3}\.)*\d{1,3}$/.test(x))
					.slice(0, 100)
					.join(', ');
			if (!ctx.sections) delete ctx.sections;
			break;
		case 'recheck_internal':
		case 'extract_risks':
		case 'check_soa':
			if (str(input.artifact_id)) ctx.artifact_id = str(input.artifact_id);
			break;
		case 'draft_plan':
			// The plan is fitted to the fieldwork days and hours, so those come first (#79).
			if (!getEngagement(app, ctx.engagement_id!).planInputs)
				throw new ValidationError(
					'Set the planning inputs first: fieldwork days, working hours and any exceptions (Plan, Events).'
				);
			break;
		case 'read_responses': {
			const doc = str(input.artifact_id);
			if (!doc) throw new ValidationError('Choose the filled-in action plan to read.');
			ctx.artifact_id = getEngagementArtifact(app, ctx.engagement_id!, doc).id;
			break;
		}
		case 'write_report': {
			// One of page one's verdict or the conclusion, from the Report tab (#249); both if none.
			const asked = (str(input.fields) ?? '')
				.split(',')
				.map((x) => x.trim())
				.filter((x) => x === 'verdict' || x === 'conclusion');
			if (asked.length) ctx.fields = [...new Set(asked)].join(',');
			break;
		}
		case 'write_report_basis': {
			const asked = (str(input.fields) ?? '')
				.split(',')
				.map((x) => x.trim())
				.filter((x) => (BASIS_DRAFTS as readonly string[]).includes(x));
			if (asked.length) ctx.fields = [...new Set(asked)].join(',');
			break;
		}
		case 'propose_findings': {
			if (str(input.unit_id)) ctx.unit_id = str(input.unit_id);
			selectedUnits(app, ctx, input.units);
			if (str(input.redraft)) {
				if (!ctx.units) throw new ValidationError('Choose the findings to redraft.');
				ctx.redraft = '1';
			}
			const valueId = str(input.value_id);
			if (valueId) {
				if (!ctx.unit_id) throw new ValidationError('Choose the finding to reword.');
				const v = findingScaleOf(app, ctx.engagement_id!).find((x) => x.id === valueId);
				if (!v) throw new ValidationError('Choose a finding value first.');
				ctx.value_code = v.code;
				ctx.value_label = v.label;
			}
			break;
		}
		case 'assess_evidence': {
			const id = str(input.evidence_item_id);
			const item = id ? listEvidence(app, ctx.engagement_id!).find((x) => x.id === id) : null;
			if (!item) throw new ValidationError('Choose the planned evidence to check.');
			ctx.evidence_item_id = item.id;
			ctx.event_id = item.eventId;
			const ids = (str(input.artifact_ids) ?? '').split(',').filter(Boolean);
			if (!ids.length) throw new ValidationError('Add the evidence to check first.');
			ctx.artifact_ids = ids.map((a) => getEngagementArtifact(app, ctx.engagement_id!, a).id).join(',');
			break;
		}
		case 'complete_findings': {
			const gap = str(input.gap);
			if (gap !== 'statement' && gap !== 'limitations' && gap !== 'advice')
				throw new ValidationError('Say what to complete: the statements, the limitations or the advice.');
			ctx.gap = gap;
			// One finding (from its card), or every finding with that gap.
			if (str(input.unit_id)) {
				const id = str(input.unit_id)!;
				if (!listAssessmentUnits(app, ctx.engagement_id!).some((u) => u.id === id))
					throw new NotFoundError('Assessment unit not found');
				ctx.unit_id = id;
			}
			selectedUnits(app, ctx, input.units);
			break;
		}
		case 'library_roles':
		case 'library_extract': {
			const doc = str(input.document_id);
			if (!doc) throw new ValidationError('Choose the library document to extract from.');
			assertLibraryDocument(app, doc);
			ctx.document_id = doc;
			const code = str(input.source_code);
			if (code) {
				if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(code)) {
					throw new ValidationError('A source code uses letters, digits, dots and dashes.', {
						source_code: 'Letters, digits, dots and dashes, for example mk397.'
					});
				}
				ctx.source_code = code;
			}
			if (str(input.source_title)) ctx.source_title = str(input.source_title)!.slice(0, 200);
			if (action === 'library_roles' && str(input.hint)) ctx.hint = str(input.hint)!.slice(0, 500);
			if (action === 'library_extract' && str(input.roles))
				ctx.roles = chosenRoles(app, ctx, str(input.roles)!);
			break;
		}
		case 'library_mapping': {
			const from = str(input.from_source);
			const to = str(input.to_source);
			if (!from || !to) throw new ValidationError('Choose the source to map and the source to map it to.');
			if (from === to) throw new ValidationError('Map a source to a different source.');
			for (const code of [from, to]) {
				if (!getSourceByCode(app, code)) throw new NotFoundError(`No source ${code}.`);
			}
			ctx.from_source = from;
			ctx.to_source = to;
			break;
		}
	}
	// Any run can carry the auditor's own instructions (#237), limited in length.
	const say = str(input.instructions)?.trim();
	if (say) {
		if (say.length > 2000) throw new ValidationError('Keep the instructions under 2,000 characters.');
		ctx.instructions = say;
	}
	return ctx;
}

/**
 * Record a new job, after checking that a person started it, AI is allowed on the engagement, a checked
 * model is set for the action and the same action is not already running there.
 */
export function createJob(
	app: AppDatabase,
	actor: Actor,
	input: { action: string; context: Record<string, unknown> },
	env: Record<string, string | undefined> = process.env,
	now = new Date()
): Job {
	if (!isHuman(actor)) throw new ForbiddenError('Only a person can start an AI action.');
	if (!isAiAction(input.action)) throw new ValidationError(`Unknown AI action ${String(input.action)}.`);
	const action = input.action;
	const ctx = validContext(app, action, input.context);
	const engagement = ctx.engagement_id ? getEngagement(app, ctx.engagement_id) : null;
	// Reword with AI (#183): the value the auditor chose is their decision, saved as their draft first.
	if (action === 'propose_findings' && ctx.unit_id && ctx.value_code && engagement) {
		const value = findingScaleOf(app, engagement.id).find((v) => v.code === ctx.value_code)!;
		const current = unitCard(app, engagement.id, ctx.unit_id).finding;
		// An approved finding stays locked (#218): the reworded redraft waits beside it with that value.
		if (
			current?.status !== 'approved' &&
			(!current || current.status !== 'draft' || current.value?.id !== value.id)
		)
			saveDraft(app, actor, engagement.id, ctx.unit_id, { findingValueId: value.id });
	}
	if (engagement && !engagement.aiAllowed) {
		throw new ForbiddenError(
			'AI is switched off for this engagement. Switch it on in the engagement details.'
		);
	}
	const { model } = resolveModel(app, action, engagement, env);

	const running = listJobs(app, { engagementId: engagement?.id ?? null }, { action, limit: 5 }).find(
		(j) => j.status === 'running'
	);
	if (running) throw new ValidationError(`"${AI_ACTIONS[action].label}" is already running here.`);

	const id = randomUUID();
	const at = now.getTime();
	const steps: JobStep[] = [
		{ at: now.toISOString(), kind: 'info', text: `Started with ${model}.` },
		...(ctx.instructions
			? [{ at: now.toISOString(), kind: 'info' as const, text: `Your instructions: ${ctx.instructions}` }]
			: [])
	];
	app.sqlite
		.prepare(
			`INSERT INTO ai_job (id, action, engagement_id, user_id, model, status, context, steps, cancel_requested, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, 'running', ?, ?, 0, ?, ?)`
		)
		.run(
			id,
			action,
			engagement?.id ?? null,
			actor.userId,
			model,
			JSON.stringify(ctx),
			JSON.stringify(steps),
			at,
			at
		);
	return getJob(app, id);
}

/** Append a progress step. Keeps the newest 200. */
export function addJobStep(app: AppDatabase, id: string, step: Omit<JobStep, 'at'>, now = new Date()): void {
	const job = getJob(app, id);
	const steps = [...job.steps, { at: now.toISOString(), ...step, text: step.text.slice(0, 500) }].slice(-200);
	app.sqlite
		.prepare('UPDATE ai_job SET steps = ?, updated_at = ? WHERE id = ?')
		.run(JSON.stringify(steps), now.getTime(), id);
}

export function finishJob(
	app: AppDatabase,
	id: string,
	status: Exclude<JobStatus, 'running'>,
	result: { summary?: string | null; error?: string | null } = {},
	now = new Date()
): void {
	app.sqlite
		.prepare(
			`UPDATE ai_job SET status = ?, summary = ?, error = ?, updated_at = ?, finished_at = ?
			  WHERE id = ? AND status = 'running'`
		)
		.run(
			status,
			result.summary?.slice(0, 4000) ?? null,
			result.error?.slice(0, 2000) ?? null,
			now.getTime(),
			now.getTime(),
			id
		);
}

/** Ask a running job to stop. The person who started it, or an admin, may cancel. */
export function requestCancel(app: AppDatabase, actor: Actor, id: string): Job {
	const job = getJob(app, id);
	if (job.userId !== actor.userId && !isAdmin(app, actor)) {
		throw new ForbiddenError('Only the person who started this AI action, or an admin, can cancel it.');
	}
	if (job.status !== 'running') return job;
	app.sqlite
		.prepare('UPDATE ai_job SET cancel_requested = 1, updated_at = ? WHERE id = ?')
		.run(Date.now(), id);
	return getJob(app, id);
}

export function isCancelRequested(app: AppDatabase, id: string): boolean {
	const row = app.sqlite.prepare('SELECT cancel_requested FROM ai_job WHERE id = ?').get(id) as
		{ cancel_requested: number } | undefined;
	return Number(row?.cancel_requested) === 1;
}

/** After a restart nothing is running any more: close jobs the previous process left open. */
export function failInterruptedJobs(app: AppDatabase, now = new Date()): number {
	return app.sqlite
		.prepare(
			`UPDATE ai_job SET status = 'failed', error = 'The app restarted while this action ran. Start it again.',
			        updated_at = ?, finished_at = ? WHERE status = 'running'`
		)
		.run(now.getTime(), now.getTime()).changes;
}

/** The requirements the auditor selected for a run (#201): each must be one of the engagement's. */
function selectedUnits(app: AppDatabase, ctx: JobContext, value: unknown): void {
	const ids = [
		...new Set(
			String(value ?? '')
				.split(',')
				.map((x) => x.trim())
				.filter(Boolean)
		)
	];
	if (!ids.length) return;
	const known = new Set(listAssessmentUnits(app, ctx.engagement_id!).map((u) => u.id));
	if (ids.some((id) => !known.has(id))) throw new NotFoundError('Assessment unit not found');
	ctx.units = ids.join(',');
}
