import { randomUUID } from 'node:crypto';
import type { AppDatabase } from '#lib/db/client.ts';
import { AI_ACTIONS, isAiAction } from './ai-settings';

/**
 * What the in-app AI cost (#157). Every model call of a run is recorded with its tokens and the cost the
 * gateway reported; calls from before recording can be filled in from the gateway's spend logs (#159).
 * Usage data like the run itself: written once, never changed, not a versioned item.
 */

export interface UsageInput {
	jobId: string | null;
	engagementId: string | null;
	userId: string | null;
	action: string | null;
	model: string;
	promptTokens: number | null;
	completionTokens: number | null;
	cost: number | null;
	requestId: string | null;
	source: 'live' | 'gateway_log';
	at: Date;
}

/** Record one call. A call already recorded under the same gateway call id is not counted twice. */
export function recordUsage(app: AppDatabase, input: UsageInput): boolean {
	const r = app.sqlite
		.prepare(
			`INSERT INTO ai_usage (id, job_id, engagement_id, user_id, action, model, prompt_tokens, completion_tokens, cost, request_id, source, at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT (request_id) DO NOTHING`
		)
		.run(
			randomUUID(),
			input.jobId,
			input.engagementId,
			input.userId,
			input.action,
			input.model,
			input.promptTokens,
			input.completionTokens,
			input.cost,
			input.requestId,
			input.source,
			input.at.getTime()
		);
	return r.changes > 0;
}

export interface CostLine {
	key: string;
	label: string;
	calls: number;
	tokens: number;
	/** US dollars; calls the gateway priced only. */
	cost: number;
}

export interface RunCost {
	jobId: string;
	label: string;
	userName: string;
	model: string;
	status: string;
	at: Date;
	calls: number;
	tokens: number;
	cost: number;
	/** False for runs from before costs were recorded (and not filled in from the gateway's logs). */
	recorded: boolean;
}

export interface EngagementCost {
	total: number;
	calls: number;
	tokens: number;
	/** Calls the gateway gave no cost for: the total leaves them out. */
	unpriced: number;
	byModel: CostLine[];
	byAction: CostLine[];
	runs: RunCost[];
}

const actionLabel = (action: string | null) =>
	action && isAiAction(action) ? AI_ACTIONS[action].label : (action ?? 'Other calls');

type Agg = { key: string | null; calls: number; tokens: number; cost: number };

function lines(rows: Agg[], label: (key: string | null) => string): CostLine[] {
	return rows
		.map((r) => ({
			key: r.key ?? '',
			label: label(r.key),
			calls: Number(r.calls),
			tokens: Number(r.tokens ?? 0),
			cost: Number(r.cost ?? 0)
		}))
		.sort((a, b) => b.cost - a.cost || b.calls - a.calls);
}

/** The AI cost of one engagement: the total, by model and action, and per run. */
export function engagementCost(app: AppDatabase, engagementId: string): EngagementCost {
	const sum = `count(*) AS calls, coalesce(sum(coalesce(prompt_tokens, 0) + coalesce(completion_tokens, 0)), 0) AS tokens, coalesce(sum(cost), 0) AS cost`;
	const head = app.sqlite
		.prepare(`SELECT ${sum}, sum(cost IS NULL) AS unpriced FROM ai_usage WHERE engagement_id = ?`)
		.get(engagementId) as Agg & { unpriced: number | null };
	const byModel = app.sqlite
		.prepare(`SELECT model AS key, ${sum} FROM ai_usage WHERE engagement_id = ? GROUP BY model`)
		.all(engagementId) as Agg[];
	const byAction = app.sqlite
		.prepare(`SELECT action AS key, ${sum} FROM ai_usage WHERE engagement_id = ? GROUP BY action`)
		.all(engagementId) as Agg[];
	const runs = app.sqlite
		.prepare(
			`SELECT j.id, j.action, j.model, j.status, j.created_at, coalesce(u.name, 'someone') AS user_name,
			        count(a.id) AS calls,
			        coalesce(sum(coalesce(a.prompt_tokens, 0) + coalesce(a.completion_tokens, 0)), 0) AS tokens,
			        coalesce(sum(a.cost), 0) AS cost
			   FROM ai_job j
			   LEFT JOIN ai_usage a ON a.job_id = j.id
			   LEFT JOIN user u ON u.id = j.user_id
			  WHERE j.engagement_id = ?
			  GROUP BY j.id
			  ORDER BY j.created_at DESC`
		)
		.all(engagementId) as {
		id: string;
		action: string;
		model: string;
		status: string;
		created_at: number;
		user_name: string;
		calls: number;
		tokens: number;
		cost: number;
	}[];
	return {
		total: Number(head.cost ?? 0),
		calls: Number(head.calls ?? 0),
		tokens: Number(head.tokens ?? 0),
		unpriced: Number(head.unpriced ?? 0),
		byModel: lines(byModel, (k) => k ?? 'unknown model'),
		byAction: lines(byAction, actionLabel),
		runs: runs.map((r) => ({
			jobId: r.id,
			label: actionLabel(r.action),
			userName: r.user_name,
			model: r.model,
			status: r.status,
			at: new Date(r.created_at),
			calls: Number(r.calls),
			tokens: Number(r.tokens),
			cost: Number(r.cost),
			recorded: Number(r.calls) > 0
		}))
	};
}

/** Just the total, for the side rail on every screen of the engagement. */
export function engagementCostTotal(app: AppDatabase, engagementId: string): number {
	const r = app.sqlite
		.prepare(`SELECT coalesce(sum(cost), 0) AS cost FROM ai_usage WHERE engagement_id = ?`)
		.get(engagementId) as { cost: number };
	return Number(r.cost ?? 0);
}

export interface InstanceCost {
	total: number;
	byEngagement: (CostLine & { engagementId: string | null })[];
	byModel: CostLine[];
}

/** The instance's AI cost for admins (Settings, AI): per engagement, per model, and calls tied to none. */
export function instanceCost(app: AppDatabase): InstanceCost {
	const sum = `count(*) AS calls, coalesce(sum(coalesce(prompt_tokens, 0) + coalesce(completion_tokens, 0)), 0) AS tokens, coalesce(sum(cost), 0) AS cost`;
	const byEngagement = app.sqlite
		.prepare(
			`SELECT a.engagement_id AS key, e.name AS name, count(*) AS calls,
			        coalesce(sum(coalesce(a.prompt_tokens, 0) + coalesce(a.completion_tokens, 0)), 0) AS tokens,
			        coalesce(sum(a.cost), 0) AS cost
			   FROM ai_usage a LEFT JOIN engagement e ON e.id = a.engagement_id
			  GROUP BY a.engagement_id`
		)
		.all() as (Agg & { name: string | null })[];
	const byModel = app.sqlite
		.prepare(`SELECT model AS key, ${sum} FROM ai_usage GROUP BY model`)
		.all() as Agg[];
	const names = new Map(byEngagement.map((r) => [r.key, r.name]));
	const perEngagement = lines(byEngagement, (k) =>
		k ? (names.get(k) ?? 'Removed engagement') : 'Not tied to an engagement (model checks and other calls)'
	).map((l) => ({ ...l, engagementId: l.key || null }));
	return {
		total: perEngagement.reduce((n, l) => n + l.cost, 0),
		byEngagement: perEngagement,
		byModel: lines(byModel, (k) => k ?? 'unknown model')
	};
}
