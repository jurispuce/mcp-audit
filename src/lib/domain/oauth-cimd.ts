import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { AppDatabase } from '#lib/db/client.ts';
import { readSetting, saveSetting } from './app-settings';
import { requireAdmin } from './users';
import { AuthorizePageError, checkRedirectUri, getClient, keepMetadataClient } from './oauth';
import type { Actor } from './write';

/**
 * Client ID Metadata Documents (#255; MCP 2026-07-28, draft-ietf-oauth-client-id-metadata-document): a
 * client names itself by an https URL whose JSON document says its name and redirect URIs, instead of
 * registering first. The document is fetched, checked and kept as a public client, fetched again after a
 * day. Dynamic Client Registration keeps working for clients that use it.
 */
const KEY = 'oauth.cimd';
/** How long a fetched document is used before it is fetched again. */
export const CIMD_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_BYTES = 5 * 1024;
const TIMEOUT_MS = 5_000;

export interface CimdPolicy {
	/** any: every client with a valid document; listed: only clients whose document is on these hosts. */
	mode: 'any' | 'listed';
	hosts: string[];
}

export function readCimdPolicy(app: AppDatabase): CimdPolicy {
	const v = readSetting<Partial<CimdPolicy> | null>(app, KEY, null);
	return { mode: v?.mode === 'listed' ? 'listed' : 'any', hosts: Array.isArray(v?.hosts) ? v.hosts : [] };
}

export function saveCimdPolicy(
	app: AppDatabase,
	actor: Actor,
	input: { mode: string; hosts: string }
): CimdPolicy {
	requireAdmin(app, actor);
	const hosts = [
		...new Set(
			input.hosts
				.split(/[\s,]+/)
				.map((h) =>
					h
						.trim()
						.toLowerCase()
						.replace(/^https?:\/\//, '')
						.replace(/\/.*$/, '')
				)
				.filter(Boolean)
		)
	];
	const policy: CimdPolicy = { mode: input.mode === 'listed' ? 'listed' : 'any', hosts };
	saveSetting(app, KEY, policy);
	return policy;
}

/** A client_id that is a metadata document's URL: https, a host, a path. */
export function isMetadataClientId(clientId: string | null | undefined): clientId is string {
	if (!clientId) return false;
	try {
		const u = new URL(clientId);
		return u.protocol === 'https:' && !!u.hostname && u.pathname.length > 1 && !u.hash && !u.username;
	} catch {
		return false;
	}
}

/** Loopback, private, link-local and other addresses a fetch must never reach (SSRF). */
export function isPrivateAddress(ip: string): boolean {
	const v = isIP(ip);
	if (v === 4) {
		const [a, b] = ip.split('.').map(Number) as [number, number];
		return (
			a === 0 ||
			a === 10 ||
			a === 127 ||
			(a === 169 && b === 254) ||
			(a === 172 && b >= 16 && b <= 31) ||
			(a === 192 && b === 168) ||
			(a === 100 && b >= 64 && b <= 127) ||
			a >= 224
		);
	}
	if (v === 6) {
		const x = ip.toLowerCase();
		if (x.startsWith('::ffff:')) return isPrivateAddress(x.slice(7));
		return x === '::' || x === '::1' || /^f[cd]/.test(x) || /^fe[89ab]/.test(x) || x.startsWith('ff');
	}
	return true;
}

export interface CimdDeps {
	fetch?: typeof fetch;
	/** The addresses a host name resolves to. */
	resolve?: (host: string) => Promise<string[]>;
	now?: Date;
}

const defaultResolve = async (host: string) => (await lookup(host, { all: true })).map((a) => a.address);

/**
 * Make sure a metadata-document client is known before the authorization or token request uses it: fetch
 * and check its document unless a fresh copy is kept. Other client ids are left to registration.
 */
export async function ensureMetadataClient(
	app: AppDatabase,
	clientId: string | null | undefined,
	deps: CimdDeps = {}
): Promise<void> {
	if (!isMetadataClientId(clientId)) return;
	const url = new URL(clientId);
	const policy = readCimdPolicy(app);
	if (policy.mode === 'listed' && !policy.hosts.includes(url.hostname.toLowerCase()))
		throw new AuthorizePageError(
			`This app (${url.hostname}) is not on this instance's list of allowed connectors. An admin adds it on Settings, Connectors.`
		);
	const now = (deps.now ?? new Date()).getTime();
	const kept = getClient(app, clientId);
	if (kept && now - kept.createdAt.getTime() < CIMD_TTL_MS) return;

	const addresses = await (deps.resolve ?? defaultResolve)(url.hostname).catch(() => [] as string[]);
	if (!addresses.length || addresses.some(isPrivateAddress))
		throw new AuthorizePageError(`The app's address ${url.hostname} cannot be reached from here.`);
	let doc: Record<string, unknown>;
	try {
		const res = await (deps.fetch ?? fetch)(url, {
			redirect: 'manual',
			signal: AbortSignal.timeout(TIMEOUT_MS),
			headers: { accept: 'application/json' }
		});
		if (res.status !== 200) throw new Error(`status ${res.status}`);
		const text = await res.text();
		if (text.length > MAX_BYTES) throw new Error('too large');
		doc = JSON.parse(text) as Record<string, unknown>;
	} catch {
		throw new AuthorizePageError(
			"The app's description could not be read. Try adding the connector again later."
		);
	}
	if (doc.client_id !== clientId)
		throw new AuthorizePageError("The app's description names a different client id.");
	const method = doc.token_endpoint_auth_method ?? 'none';
	if (method !== 'none')
		throw new AuthorizePageError('This app signs in with a method mcp-audit does not support.');
	const uris = Array.isArray(doc.redirect_uris) ? doc.redirect_uris.filter((u) => typeof u === 'string') : [];
	if (!uris.length) throw new AuthorizePageError("The app's description lists no return address.");
	let redirectUris: string[];
	try {
		redirectUris = (uris as string[]).map(checkRedirectUri);
	} catch {
		throw new AuthorizePageError("The app's description lists a return address mcp-audit cannot use.");
	}
	const name =
		typeof doc.client_name === 'string' && doc.client_name.trim()
			? doc.client_name.trim().slice(0, 100)
			: url.hostname;
	const clientUri =
		typeof doc.client_uri === 'string' && /^https:\/\//.test(doc.client_uri) ? doc.client_uri : null;
	keepMetadataClient(app, { clientId, name, redirectUris, clientUri }, now);
}
