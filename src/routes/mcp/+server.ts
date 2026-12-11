import {
	createMcpHandler,
	isLegacyRequest,
	WebStandardStreamableHTTPServerTransport
} from '@modelcontextprotocol/server';
import { mcpActor, resolvePersonalToken } from '#lib/domain/auth.ts';
import { TooManyAttemptsError } from '#lib/domain/errors.ts';
import { endpoints, resolveAccessToken } from '#lib/domain/oauth.ts';
import { addressKey, assertNotLocked, POLICIES, recordFailure } from '#lib/domain/throttle.ts';
import { AGENT_NAME, createMcpServer } from '#lib/mcp/server.ts';
import { skillCatalog } from '#lib/mcp/skills-extension.ts';
import { appDatabase } from '#lib/server/db.ts';
import { CORS } from '#lib/server/oauth-http.ts';
import type { RequestHandler } from './$types';

/**
 * MCP over Streamable HTTP, protocol 2026-07-28 and the 2025-era revisions (#253), served by a fresh,
 * stateless server per request. Two kinds of bearer
 * token work: a personal access token (`mcpa_…`, made in Settings, Access tokens, for Claude Code
 * and the Desktop bridge) or an OAuth access token (`mcpo_…`, for custom connectors, #75). Writes are
 * made by the person as user and the client as agent: "Claude on behalf of <person>".
 */
const handle: RequestHandler = async ({ request, url, getClientAddress }) => {
	const app = appDatabase();
	const throttle = addressKey('token', getClientAddress());
	try {
		assertNotLocked(app, [throttle]);
	} catch (e) {
		if (!(e instanceof TooManyAttemptsError)) throw e;
		return new Response(JSON.stringify({ error: 'too_many_attempts', message: e.message }), {
			status: 429,
			headers: { 'content-type': 'application/json', 'retry-after': String(e.retryAfterSeconds) }
		});
	}

	const token = (request.headers.get('authorization') ?? '').match(/^Bearer\s+(\S+)$/i)?.[1] ?? null;
	const personal = resolvePersonalToken(app, token);
	const oauth = personal ? null : resolveAccessToken(app, token, url.origin);
	if (!personal && !oauth) {
		// Count wrong tokens, not requests without one (clients probe before they send credentials).
		if (request.headers.has('authorization')) recordFailure(app, throttle, POLICIES.token);
		// RFC 9728: point the client at the metadata that says how to get a token.
		const challenge = `Bearer resource_metadata="${endpoints(url.origin).resourceMetadata}"${token ? ', error="invalid_token"' : ''}`;
		return new Response(
			JSON.stringify({
				error: token ? 'invalid_token' : 'unauthorized',
				message:
					'Sign in: add mcp-audit as a connector (OAuth), or send a personal access token, Authorization: Bearer mcpa_… (Settings, Access tokens).'
			}),
			{
				status: 401,
				headers: { ...CORS, 'content-type': 'application/json', 'www-authenticate': challenge }
			}
		);
	}

	const user = (personal ?? oauth)!.user;
	const actor = oauth ? mcpActor(user, oauth.clientName) : mcpActor(user, AGENT_NAME);
	const authInfo = {
		token: 'redacted',
		clientId: personal ? personal.tokenId : oauth!.grantId,
		scopes: [],
		extra: { userId: user.id }
	};
	// Both protocol eras (#253), one fresh server per request either way, and always one JSON answer:
	// behind Cloudflare a response must start at once, so nothing is streamed (#92).
	let body: unknown;
	if (request.method === 'POST')
		try {
			body = await request.clone().json();
		} catch {
			body = undefined;
		}
	// The audit skills through the Skills extension (#254), the same catalog for both eras.
	const skills = await skillCatalog(app);
	let response: Response;
	if (await isLegacyRequest(request, body)) {
		// 2025-era clients (initialize, then requests): the stateless transport, as before.
		const server = createMcpServer(app, user, actor, skills);
		const transport = new WebStandardStreamableHTTPServerTransport({
			sessionIdGenerator: undefined,
			enableJsonResponse: true
		});
		await server.connect(transport);
		try {
			response = await transport.handleRequest(request, { authInfo, parsedBody: body });
		} finally {
			await server.close();
		}
	} else {
		// 2026-07-28: no handshake, the version in each request, server/discover.
		response = await createMcpHandler(() => createMcpServer(app, user, actor, skills), {
			legacy: 'reject',
			responseMode: 'json'
		}).fetch(request, { authInfo });
	}
	// Browser-based MCP clients need to read the response and its headers.
	const out = new Response(response.body, response);
	out.headers.set('access-control-allow-origin', '*');
	out.headers.set('access-control-expose-headers', 'mcp-session-id, www-authenticate');
	return out;
};

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
export const OPTIONS: RequestHandler = () => new Response(null, { status: 204, headers: CORS });
