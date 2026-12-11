import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppDatabase } from '#lib/db/client.ts';
import { createTestDatabase } from '#lib/db/test-db.ts';
import { ForbiddenError } from './errors';
import { authorizationServerMetadata, getClient, validateAuthorizeRequest } from './oauth';
import {
	CIMD_TTL_MS,
	ensureMetadataClient,
	isMetadataClientId,
	isPrivateAddress,
	saveCimdPolicy
} from './oauth-cimd';
import { createFirstAdmin, createUser } from './users';
import type { Actor } from './write';

const ID = 'https://client.example.com/oauth/metadata.json';
const doc = (over: Record<string, unknown> = {}) => ({
	client_id: ID,
	client_name: 'Example Assistant',
	redirect_uris: ['https://client.example.com/callback'],
	token_endpoint_auth_method: 'none',
	...over
});
let fetched = 0;
const deps = (body: unknown, addresses = ['93.184.216.34']) => ({
	resolve: async () => addresses,
	fetch: (async () => {
		fetched++;
		return new Response(JSON.stringify(body), { status: 200 });
	}) as unknown as typeof fetch
});

let app: AppDatabase;
let admin: Actor;
beforeEach(async () => {
	app = createTestDatabase();
	fetched = 0;
	const a = await createFirstAdmin(app, {
		name: 'Ada',
		email: 'ada@example.test',
		password: 'correct horse battery'
	});
	admin = { userId: a.id, channel: 'ui' };
});
afterEach(() => app.close());

describe('client ID metadata documents (#255)', () => {
	it('reads a client from its document, keeps it a day, and the authorization request then works', async () => {
		expect(authorizationServerMetadata('https://x.test')).toMatchObject({
			client_id_metadata_document_supported: true,
			authorization_response_iss_parameter_supported: true
		});
		expect(isMetadataClientId(ID)).toBe(true);
		expect(isMetadataClientId('mcpc_abc')).toBe(false);
		expect(isMetadataClientId('http://client.example.com/m.json')).toBe(false);

		const now = new Date('2026-12-11T10:00:00Z');
		await ensureMetadataClient(app, ID, { ...deps(doc()), now });
		expect(getClient(app, ID)).toMatchObject({ name: 'Example Assistant', authMethod: 'none' });
		await ensureMetadataClient(app, ID, { ...deps(doc()), now: new Date(now.getTime() + 1000) });
		expect(fetched).toBe(1);
		await ensureMetadataClient(app, ID, {
			...deps(doc({ client_name: 'Renamed' })),
			now: new Date(now.getTime() + CIMD_TTL_MS + 1)
		});
		expect(getClient(app, ID)!.name).toBe('Renamed');

		const params = new URLSearchParams({
			response_type: 'code',
			client_id: ID,
			redirect_uri: 'https://client.example.com/callback',
			code_challenge: 'a'.repeat(43),
			code_challenge_method: 'S256',
			state: 's'
		});
		expect(validateAuthorizeRequest(app, params, 'https://x.test').client.clientId).toBe(ID);
	});

	it('refuses a document that names another client, a private address, a confidential method, or an unlisted host', async () => {
		await expect(
			ensureMetadataClient(app, ID, deps(doc({ client_id: 'https://evil.test/m.json' })))
		).rejects.toThrow(/different client id/);
		await expect(ensureMetadataClient(app, ID, deps(doc(), ['10.0.0.5']))).rejects.toThrow(
			/cannot be reached/
		);
		await expect(
			ensureMetadataClient(app, ID, deps(doc({ token_endpoint_auth_method: 'private_key_jwt' })))
		).rejects.toThrow(/method/);
		await expect(
			ensureMetadataClient(app, ID, deps(doc({ redirect_uris: ['javascript:alert(1)'] })))
		).rejects.toThrow(/return address/);
		for (const ip of ['127.0.0.1', '192.168.1.2', '169.254.169.254', '::1', 'fd00::1', '::ffff:10.0.0.1'])
			expect(isPrivateAddress(ip), ip).toBe(true);
		expect(isPrivateAddress('93.184.216.34')).toBe(false);

		// Only an admin sets the list; then only listed hosts sign in.
		const { user } = await createUser(app, admin, { name: 'Bo', email: 'bo@example.test', role: 'auditor' });
		expect(() =>
			saveCimdPolicy(app, { userId: user.id, channel: 'ui' }, { mode: 'listed', hosts: '' })
		).toThrow(ForbiddenError);
		saveCimdPolicy(app, admin, { mode: 'listed', hosts: 'https://claude.ai/\nanthropic.com' });
		await expect(ensureMetadataClient(app, ID, deps(doc()))).rejects.toThrow(/not on this instance's list/);
		saveCimdPolicy(app, admin, { mode: 'listed', hosts: 'client.example.com' });
		await ensureMetadataClient(app, ID, deps(doc()));
		expect(getClient(app, ID)).not.toBeNull();
	});
});
