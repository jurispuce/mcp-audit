import type { AppDatabase } from '#lib/db/client.ts';
import {
	checkToolCalling,
	keyUsage,
	listGatewayModels,
	type FetchLike,
	type Gateway,
	type KeyUsage
} from '#lib/ai/llm.ts';
import { readSetting, saveSetting } from './app-settings';
import { ForbiddenError, NotFoundError, ValidationError } from './errors';
import { requireAdmin } from './users';
import type { Actor } from './write';

/**
 * In-app AI settings: the LiteLLM gateway, the models it offers, and which model runs each action.
 * Instance settings, not audit data, so they live in `app_setting` and are not versioned. Admins edit
 * them; the gateway key is write-only and never leaves the server.
 */

export const AI_ACTIONS = {
	recognise_documents: {
		label: 'Recognise documents',
		skill: 'audit-document-analysis',
		scope: 'engagement'
	},
	describe_images: {
		label: 'Describe images',
		skill: 'audit-event-debrief',
		scope: 'engagement'
	},
	derive_roles: {
		label: 'Derive roles from documents',
		skill: 'audit-role-discovery',
		scope: 'engagement'
	},
	extract_internal: {
		label: 'Extract requirements',
		skill: 'audit-document-analysis',
		scope: 'engagement'
	},
	recheck_internal: {
		label: 'Recheck against new version',
		skill: 'audit-document-analysis',
		scope: 'engagement'
	},
	extract_risks: {
		label: 'Extract risks',
		skill: 'audit-engagement-setup',
		scope: 'engagement'
	},
	check_soa: {
		label: 'Check scope against SoA',
		skill: 'audit-engagement-setup',
		scope: 'engagement'
	},
	draft_plan: { label: 'Draft plan', skill: 'audit-plan-builder', scope: 'engagement' },
	process_event: {
		label: 'Process event materials',
		skill: 'audit-event-debrief',
		scope: 'engagement'
	},
	process_files: {
		label: 'Process uploaded files',
		skill: 'audit-event-debrief',
		scope: 'engagement'
	},
	clarify_evidence: {
		label: 'Clarify with AI',
		skill: 'audit-event-debrief',
		scope: 'engagement'
	},
	propose_findings: {
		label: 'Propose finding(s)',
		skill: 'audit-assurance-review',
		scope: 'engagement'
	},
	// The auditee's filled-in corrective action plan, read into answers to accept (#166).
	read_responses: {
		label: 'Read the answers with AI',
		skill: 'audit-response-review',
		scope: 'engagement'
	},
	// Is each answer to a non-conformity good enough (#167): comments for the auditor, nothing changed.
	review_responses: {
		label: 'Review the answers with AI',
		skill: 'audit-response-review',
		scope: 'engagement'
	},
	// Page one's verdict and part 8's conclusion, drafted for the lead auditor to accept (#167).
	write_report: {
		label: 'Draft the verdict and conclusion',
		skill: 'audit-report-writer',
		scope: 'engagement'
	},
	// The report basis (#230): objective, exclusions, independence, method, distribution, classification,
	// proposed for the lead auditor to accept.
	write_report_basis: {
		label: 'Draft the report basis',
		skill: 'audit-report-writer',
		scope: 'engagement'
	},
	// Evidence the notes show will not come (#193): proposed as will not be provided, with the reason.
	// Evidence the auditor added on its row (#198): AI judges it and proposes the links and the status.
	assess_evidence: {
		label: 'Check the evidence with AI',
		skill: 'audit-event-debrief',
		scope: 'engagement'
	},
	suggest_closure: {
		label: 'Suggest which to close',
		skill: 'audit-event-debrief',
		scope: 'engagement'
	},
	// What a finding lacks for the report (#194): a statement, or a Not verified one's limitation.
	complete_findings: {
		label: 'Complete findings with AI',
		skill: 'audit-report-writer',
		scope: 'engagement'
	},
	library_roles: {
		label: 'Find whom a library document applies to',
		skill: 'audit-library-curator',
		scope: 'library'
	},
	library_extract: {
		label: 'Extract requirements from a library document',
		skill: 'audit-library-curator',
		scope: 'library'
	},
	library_mapping: { label: 'Propose mapping', skill: 'audit-library-curator', scope: 'library' }
} as const;

export type AiAction = keyof typeof AI_ACTIONS;
export const AI_ACTION_KEYS = Object.keys(AI_ACTIONS) as AiAction[];

export function isAiAction(value: unknown): value is AiAction {
	return typeof value === 'string' && value in AI_ACTIONS;
}

export interface ModelCheck {
	ok: boolean;
	message: string;
	at: string;
}

export interface AiModel {
	id: string;
	check: ModelCheck | null;
}

export interface AiSettings {
	baseUrl: string;
	/** Where the base URL comes from: saved in the app, or the LITELLM_BASE_URL environment default. */
	baseUrlFrom: 'settings' | 'environment' | 'none';
	hasKey: boolean;
	keyFrom: 'settings' | 'environment' | 'none';
	models: AiModel[];
	/** Model per action; `default` runs any action without its own model. */
	assignments: Partial<Record<AiAction | 'default', string>>;
	/** Research actions may search the web through the gateway (`web_search_options`). */
	webSearch: boolean;
	configured: boolean;
}

/** Actions that can research on the web when web search is on. */
export const RESEARCH_ACTIONS: readonly AiAction[] = ['extract_risks'];

const KEYS = {
	gateway: 'ai.gateway',
	models: 'ai.models',
	assignments: 'ai.assignments',
	research: 'ai.research'
} as const;

type Env = Record<string, string | undefined>;

interface StoredGateway {
	baseUrl?: string | null;
	apiKey?: string | null;
}

const sameAddress = (a: string, b: string) => {
	const plain = (u: string) => u.trim().replace(/\/+$/, '').replace(/\/v1$/, '').toLowerCase();
	return plain(a) === plain(b);
};

/**
 * The environment's key, for the address in use. Where the environment names a gateway too, its key
 * belongs to that gateway and is sent nowhere else (#95): an admin who points the instance at a
 * gateway of their own does not send it the key the instance was given.
 */
function envKeyFor(baseUrl: string, env: Env): string {
	const key = env.LITELLM_API_KEY?.trim() ?? '';
	const envUrl = env.LITELLM_BASE_URL?.trim();
	return key && (!envUrl || sameAddress(envUrl, baseUrl)) ? key : '';
}

/** The gateway to call: saved settings first, then the environment defaults. Server-side only. */
export function gatewayOf(app: AppDatabase, env: Env = process.env): Gateway | null {
	const saved = readSetting<StoredGateway>(app, KEYS.gateway, {});
	const baseUrl = saved.baseUrl?.trim() || env.LITELLM_BASE_URL?.trim() || '';
	if (!baseUrl) return null;
	return { baseUrl, apiKey: saved.apiKey?.trim() || envKeyFor(baseUrl, env) || null };
}

function modelsOf(app: AppDatabase): AiModel[] {
	return readSetting<AiModel[]>(app, KEYS.models, []);
}

function assignmentsOf(app: AppDatabase): AiSettings['assignments'] {
	return readSetting<AiSettings['assignments']>(app, KEYS.assignments, {});
}

/** What the settings screen shows. Never includes the key itself. */
export function getAiSettings(app: AppDatabase, env: Env = process.env): AiSettings {
	const saved = readSetting<StoredGateway>(app, KEYS.gateway, {});
	const savedUrl = saved.baseUrl?.trim();
	const envUrl = env.LITELLM_BASE_URL?.trim();
	const savedKey = saved.apiKey?.trim();
	const envKey = envKeyFor(savedUrl || envUrl || '', env);
	return {
		baseUrl: savedUrl || envUrl || '',
		baseUrlFrom: savedUrl ? 'settings' : envUrl ? 'environment' : 'none',
		hasKey: !!(savedKey || envKey),
		keyFrom: savedKey ? 'settings' : envKey ? 'environment' : 'none',
		models: modelsOf(app),
		assignments: assignmentsOf(app),
		webSearch: readSetting<{ webSearch?: boolean }>(app, KEYS.research, {}).webSearch === true,
		configured: !!(savedUrl || envUrl)
	};
}

/**
 * What the instance's gateway key has used of its budget, where the gateway tells (#95). An instance
 * on someone else's gateway (a tenant on the operator's) sees here how much AI it has left.
 */
export async function gatewayUsage(
	app: AppDatabase,
	opts: { fetch?: FetchLike; env?: Env } = {}
): Promise<KeyUsage | null> {
	const gw = gatewayOf(app, opts.env);
	return gw ? keyUsage(gw, opts) : null;
}

/** Models that passed the tool-calling check: the only ones that may run an action. */
export function usableModels(app: AppDatabase): string[] {
	return modelsOf(app)
		.filter((m) => m.check?.ok)
		.map((m) => m.id);
}

function validUrl(value: string): string {
	const url = value.trim();
	if (!url) return '';
	try {
		const u = new URL(url);
		if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error();
	} catch {
		throw new ValidationError('Enter the gateway address as an http or https URL.', {
			base_url: 'Enter an http or https URL, for example http://litellm:4000.'
		});
	}
	return url.replace(/\/+$/, '');
}

/**
 * Save the gateway address and, when given, a new key. An empty key keeps the saved one; `clearKey`
 * removes it (the environment default then applies, if any).
 */
export function saveGateway(
	app: AppDatabase,
	actor: Actor,
	input: { baseUrl: string; apiKey?: string | null; clearKey?: boolean }
): void {
	requireAdmin(app, actor);
	const saved = readSetting<StoredGateway>(app, KEYS.gateway, {});
	const next: StoredGateway = { baseUrl: validUrl(input.baseUrl) || null, apiKey: saved.apiKey ?? null };
	if (input.clearKey) next.apiKey = null;
	else if (input.apiKey?.trim()) next.apiKey = input.apiKey.trim();
	saveSetting(app, KEYS.gateway, next);
}

/**
 * Let research actions search the web. The gateway passes `web_search_options` to models that can
 * search (in LiteLLM: Claude, with web search enabled for the organisation in the Anthropic Console,
 * and OpenAI's search models); a model that cannot makes the action fail with the gateway's message.
 */
export function saveResearch(app: AppDatabase, actor: Actor, input: { webSearch: boolean }): void {
	requireAdmin(app, actor);
	saveSetting(app, KEYS.research, { webSearch: input.webSearch === true });
}

/** Whether a job of this action searches the web. */
export function webSearchFor(app: AppDatabase, action: AiAction): boolean {
	return (
		RESEARCH_ACTIONS.includes(action) &&
		readSetting<{ webSearch?: boolean }>(app, KEYS.research, {}).webSearch === true
	);
}

/** The gateway's model list, to pick from. */
export async function gatewayModels(
	app: AppDatabase,
	actor: Actor,
	opts: { fetch?: FetchLike; env?: Env } = {}
): Promise<string[]> {
	requireAdmin(app, actor);
	const gw = gatewayOf(app, opts.env);
	if (!gw) throw new ValidationError('Set the gateway address first.');
	return listGatewayModels(gw, opts);
}

/**
 * Add a model (or re-check one) and run the tool-calling check. The result is stored with the model;
 * a model that fails stays listed with the reason, but cannot be assigned or run.
 */
export async function checkModel(
	app: AppDatabase,
	actor: Actor,
	model: string,
	opts: { fetch?: FetchLike; env?: Env; now?: Date } = {}
): Promise<AiModel> {
	requireAdmin(app, actor);
	const id = model.trim();
	if (!id)
		throw new ValidationError('Enter a model name.', { model: 'Enter the model name the gateway uses.' });
	if (id.length > 200) throw new ValidationError('That model name is too long.', { model: 'Too long.' });
	const gw = gatewayOf(app, opts.env);
	if (!gw) throw new ValidationError('Set the gateway address first.');
	const result = await checkToolCalling(gw, id, opts);
	const entry: AiModel = {
		id,
		check: { ok: result.ok, message: result.message, at: (opts.now ?? new Date()).toISOString() }
	};
	const models = modelsOf(app).filter((m) => m.id !== id);
	models.push(entry);
	models.sort((a, b) => a.id.localeCompare(b.id));
	saveSetting(app, KEYS.models, models);
	if (!result.ok) {
		// A model that stops passing is taken off every action it was assigned to.
		const assignments = assignmentsOf(app);
		for (const [k, v] of Object.entries(assignments)) if (v === id) delete assignments[k as AiAction];
		saveSetting(app, KEYS.assignments, assignments);
	}
	return entry;
}

export function removeModel(app: AppDatabase, actor: Actor, model: string): void {
	requireAdmin(app, actor);
	saveSetting(
		app,
		KEYS.models,
		modelsOf(app).filter((m) => m.id !== model)
	);
	const assignments = assignmentsOf(app);
	for (const [k, v] of Object.entries(assignments)) if (v === model) delete assignments[k as AiAction];
	saveSetting(app, KEYS.assignments, assignments);
}

/** Choose the model for each action (and the default). Only checked models can be assigned. */
export function assignModels(
	app: AppDatabase,
	actor: Actor,
	input: Partial<Record<AiAction | 'default', string | null>>
): void {
	requireAdmin(app, actor);
	const usable = new Set(usableModels(app));
	const next = assignmentsOf(app);
	const fields: Record<string, string> = {};
	for (const [key, value] of Object.entries(input)) {
		if (key !== 'default' && !isAiAction(key)) continue;
		const k = key as AiAction | 'default';
		if (!value) {
			delete next[k];
			continue;
		}
		if (!usable.has(value)) {
			fields[k] = `${value} has not passed the tool-calling check.`;
			continue;
		}
		next[k] = value;
	}
	if (Object.keys(fields).length) {
		throw new ValidationError('Only a model that passed the tool-calling check can run an action.', fields);
	}
	saveSetting(app, KEYS.assignments, next);
}

/**
 * The model that runs an action. An engagement's llm_profile limits it to that one model; otherwise the
 * action's own model, else the default. The model must have passed the tool-calling check.
 */
export function resolveModel(
	app: AppDatabase,
	action: AiAction,
	engagement: { llmProfile: string | null } | null,
	env: Env = process.env
): { gateway: Gateway; model: string } {
	const gateway = gatewayOf(app, env);
	if (!gateway) {
		throw new ForbiddenError('In-app AI is not set up. An admin sets the AI gateway in Settings, AI.');
	}
	const usable = new Set(usableModels(app));
	const profile = engagement?.llmProfile?.trim();
	if (profile) {
		if (!usable.has(profile)) {
			throw new ForbiddenError(
				`This engagement is limited to the model ${profile}, which has not passed the tool-calling check. An admin can check it in Settings, AI.`
			);
		}
		return { gateway, model: profile };
	}
	const assignments = assignmentsOf(app);
	const model = assignments[action] ?? assignments.default;
	if (!model) {
		throw new NotFoundError(
			`No model is set for "${AI_ACTIONS[action].label}". An admin chooses one in Settings, AI.`
		);
	}
	if (!usable.has(model)) {
		throw new ForbiddenError(`The model ${model} has not passed the tool-calling check.`);
	}
	return { gateway, model };
}

/** Whether in-app AI can run at all, for showing or disabling the buttons. */
export function aiAvailable(app: AppDatabase, env: Env = process.env): boolean {
	return !!gatewayOf(app, env) && usableModels(app).length > 0;
}

/** Validate an engagement's llm_profile against the checked models; empty means no limit. */
export function assertProfileUsable(app: AppDatabase, profile: string | null | undefined): void {
	if (!profile) return;
	if (!usableModels(app).includes(profile)) {
		throw new ValidationError('Choose a model that passed the tool-calling check.', {
			llm_profile: `${profile} has not passed the tool-calling check.`
		});
	}
}
