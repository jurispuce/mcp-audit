import type { AppDatabase } from '#lib/db/client.ts';
import type { FetchLike, KeyUsage } from '#lib/ai/llm.ts';
import { money } from '#lib/format.ts';
import { gatewayUsage } from './ai-settings';
import { readSetting, saveSetting } from './app-settings';
import { sendEmail, emailSettings, type EmailDeps } from './email';
import { aiBudgetRequestEmail, type Instance } from './email-templates';
import { ForbiddenError, ValidationError } from './errors';
import { appliedProfile } from './tenant-profile';
import { getUser, isAdmin } from './users';
import type { Actor } from './write';

/**
 * The instance's AI budget for its admins (#158): the figure from the gateway, cached for a minute so the
 * side rail does not ask the gateway on every screen, and Request more AI budget, sent to whoever runs
 * the instance.
 */

type Env = Record<string, string | undefined>;

let cached: { at: number; value: KeyUsage | null } | null = null;
const CACHE_MS = 60_000;

/** The gateway's figure for this instance's key, at most a minute old; null where the gateway says none. */
export async function cachedGatewayUsage(
	app: AppDatabase,
	opts: { fetch?: FetchLike; env?: Env; now?: number } = {}
): Promise<KeyUsage | null> {
	const now = opts.now ?? Date.now();
	if (cached && now - cached.at < CACHE_MS) return cached.value;
	let value: KeyUsage | null = null;
	try {
		value = await gatewayUsage(app, opts);
	} catch {
		value = null;
	}
	cached = { at: now, value };
	return value;
}

/** Forget the cached figure (after a request, and in tests). */
export function clearUsageCache(): void {
	cached = null;
}

export interface BudgetLine {
	text: string;
	/** Under a fifth left, used up, or switched off. */
	warn: boolean;
}

/** The rail's line for admins, for example "AI budget: $6.80 left of $10.00". */
export function budgetLine(u: KeyUsage | null): BudgetLine | null {
	if (!u) return null;
	if (u.blocked) return { text: 'AI is switched off', warn: true };
	if (u.budget === null) return { text: `AI used: ${money(u.spend)}, no limit`, warn: false };
	const left = Math.max(0, u.budget - u.spend);
	return {
		text: left === 0 ? `AI budget used up (${money(u.budget)})` : `AI budget: ${money(left)} left of ${money(u.budget)}`,
		warn: left < u.budget * 0.2
	};
}

export interface BudgetRequest {
	at: string;
	userId: string;
	userName: string;
	amount: number | null;
	note: string | null;
	used: string;
	sentTo: string;
}

const KEY = 'ai.budget_requests';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Where a request goes: the operator contact of the tenant profile, or OPERATOR_CONTACT, when it is an email. */
export function operatorEmail(app: AppDatabase, env: Env = process.env): string | null {
	const candidates = [appliedProfile(app)?.operator?.contact, env.OPERATOR_CONTACT];
	return candidates.map((c) => c?.trim() ?? '').find((c) => EMAIL.test(c)) ?? null;
}

export function listBudgetRequests(app: AppDatabase): BudgetRequest[] {
	return readSetting<BudgetRequest[]>(app, KEY, []);
}

/** Why Request more AI budget cannot send now, in words; null when it can. */
export function budgetRequestBlock(app: AppDatabase, env: Env = process.env, now = new Date()): string | null {
	if (!operatorEmail(app, env))
		return 'This instance has no operator email to send the request to. Whoever runs it sets one as the operator contact.';
	if (!emailSettings(env).configured) return 'Email is not set up on this instance, so the request cannot be sent.';
	const last = listBudgetRequests(app)[0];
	if (last && now.getTime() - new Date(last.at).getTime() < DAY_MS)
		return `More AI budget was asked for on ${last.at.slice(0, 10)} by ${last.userName}. Ask again after a day.`;
	return null;
}

/** An admin asks for more AI budget: an email to the operator, and the request listed on Settings, AI. */
export async function requestMoreBudget(
	app: AppDatabase,
	actor: Actor,
	input: { amount?: string | null; note?: string | null },
	deps: EmailDeps & { instance: Instance; usage: KeyUsage | null }
): Promise<BudgetRequest> {
	if (!isAdmin(app, actor)) throw new ForbiddenError('Only an admin can ask for more AI budget.');
	const env = deps.env ?? process.env;
	const now = deps.now ?? new Date();
	const blocked = budgetRequestBlock(app, env, now);
	if (blocked) throw new ValidationError(blocked);
	const raw = (input.amount ?? '').trim().replace(/^\$/, '');
	const amount = raw ? Number(raw) : null;
	if (amount !== null && (!Number.isFinite(amount) || amount <= 0 || amount > 100_000))
		throw new ValidationError('Give the amount in US dollars, for example 20, or leave it empty.', {
			amount: 'An amount in US dollars'
		});
	const note = (input.note ?? '').trim().slice(0, 1000) || null;
	const user = getUser(app, actor.userId);
	const u = deps.usage;
	const used = !u
		? 'not known (the gateway does not say)'
		: u.budget === null
			? `${money(u.spend)}, no limit set`
			: `${money(u.spend)} of ${money(u.budget)}`;
	const to = operatorEmail(app, env)!;
	await sendEmail(
		app,
		{
			...aiBudgetRequestEmail(deps.instance, {
				askedBy: user.name,
				askedByEmail: user.email,
				used,
				amount: amount !== null ? money(amount) : null,
				note
			}),
			to,
			kind: 'ai_budget_request'
		},
		deps
	);
	const request: BudgetRequest = {
		at: now.toISOString(),
		userId: user.id,
		userName: user.name,
		amount,
		note,
		used,
		sentTo: to
	};
	saveSetting(app, KEY, [request, ...listBudgetRequests(app)].slice(0, 50), now);
	return request;
}
