import { ADMIN, expect, loginAs, seed, test } from '../helpers';
import { createToken } from '../mcp-helpers';

/**
 * Both protocol eras on the same endpoint (#253): 2026-07-28 (no handshake, the version in each request,
 * server/discover, cache hints) and 2025-11-25 (initialize, then requests), as Claude's clients may still use.
 */
test.beforeEach(async ({ page }) => {
	await seed(page.request);
	await loginAs(page, ADMIN);
});

const post = (
	page: import('@playwright/test').Page,
	token: string,
	body: unknown,
	headers: Record<string, string> = {}
) =>
	page.request.post('/mcp', {
		headers: {
			authorization: `Bearer ${token}`,
			'content-type': 'application/json',
			accept: 'application/json, text/event-stream',
			...headers
		},
		data: body
	});

test('a 2026-07-28 client discovers the server and lists tools without a handshake', async ({ page }) => {
	const token = await createToken(page, 'Modern client');
	const meta = {
		'io.modelcontextprotocol/protocolVersion': '2026-07-28',
		'io.modelcontextprotocol/clientCapabilities': {},
		'io.modelcontextprotocol/clientInfo': { name: 'e2e', version: '1' }
	};
	const discover = await post(
		page,
		token,
		{ jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: meta } },
		{ 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'server/discover' }
	);
	expect(discover.status()).toBe(200);
	const d = (await discover.json()).result;
	// 2025-era clients negotiate through initialize instead (the next test).
	expect(d.supportedVersions).toContain('2026-07-28');
	expect(d.capabilities.tools).toBeDefined();
	expect(d._meta['io.modelcontextprotocol/serverInfo'].name).toBe('mcp-audit');

	const list = await post(
		page,
		token,
		{ jsonrpc: '2.0', id: 2, method: 'tools/list', params: { _meta: meta } },
		{ 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/list' }
	);
	const l = (await list.json()).result;
	expect(l.resultType).toBe('complete');
	expect(l).toMatchObject({ ttlMs: 60000, cacheScope: 'private' });
	const names = l.tools.map((t: { name: string }) => t.name);
	expect(names).toContain('get_engagement_overview');
	// The same order every time, so clients can cache it.
	const again = (
		await (
			await post(
				page,
				token,
				{ jsonrpc: '2.0', id: 3, method: 'tools/list', params: { _meta: meta } },
				{ 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/list' }
			)
		).json()
	).result.tools.map((t: { name: string }) => t.name);
	expect(again).toEqual(names);
});

test('a 2025-11-25 client still initializes and calls tools', async ({ page }) => {
	const token = await createToken(page, 'Legacy client');
	const init = await post(page, token, {
		jsonrpc: '2.0',
		id: 1,
		method: 'initialize',
		params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } }
	});
	expect(init.status()).toBe(200);
	const r = (await init.json()).result;
	expect(r.protocolVersion).toBe('2025-11-25');
	expect(r.serverInfo.name).toBe('mcp-audit');
	const call = await post(
		page,
		token,
		{ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_engagements', arguments: {} } },
		{ 'mcp-protocol-version': '2025-11-25' }
	);
	expect(call.status()).toBe(200);
	const c = (await call.json()).result;
	expect(c.isError ?? false).toBe(false);
	expect(JSON.parse(c.content[0].text)).toHaveProperty('engagements');
});
