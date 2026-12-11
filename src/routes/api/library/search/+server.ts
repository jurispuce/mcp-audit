import { listInternal } from '#lib/domain/internal.ts';
import { getSourceByCode, searchRequirements, type Requirement } from '#lib/domain/library.ts';
import { appDatabase } from '#lib/server/db.ts';
import { answer } from '#lib/server/json.ts';
import type { RequestHandler } from './$types';

/** Requirement search for pickers (link targets, translations); `source` limits it to one source. */
export const GET: RequestHandler = ({ url }) =>
	answer(() => {
		const app = appDatabase();
		const code = url.searchParams.get('source');
		const source = code ? getSourceByCode(app, code) : null;
		const q = url.searchParams.get('q') ?? '';
		const exclude = url.searchParams.get('exclude');
		// Inside an engagement, its internal requirements first (#191): an internal requirement can
		// detail or implement another of the same auditee. Never another auditee's.
		const engagementId = url.searchParams.get('engagement');
		const words = q.toLowerCase().split(/\s+/).filter(Boolean);
		const internal: (Requirement & { snippet: string })[] =
			engagementId && !code && words.length
				? listInternal(app, engagementId)
						.filter((r) => r.id !== exclude)
						.filter((r) => words.every((w) => `${r.refCode} ${r.title}`.toLowerCase().includes(w)))
						.slice(0, 10)
						.map((r) => ({
							id: r.id,
							sourceId: r.sourceId,
							sourceCode: 'internal',
							sourceTitle: r.sourceTitle,
							refCode: r.refCode,
							title: r.title,
							text: null,
							sourceText: null,
							roles: [],
							language: r.language,
							translationOf: null,
							parentId: null,
							locator: null,
							origin: 'internal',
							status: 'active',
							auditable: true,
							position: 0,
							version: r.version,
							snippet: ''
						}))
				: [];
		return {
			results: [
				...internal,
				...searchRequirements(app, q, {
					limit: 20,
					excludeId: url.searchParams.get('exclude') ?? undefined,
					sourceId: source?.id,
					// Mapping a proposed import: its own requirements are proposed too.
					includeProposed: source?.status === 'proposed'
				})
			]
		};
	});
