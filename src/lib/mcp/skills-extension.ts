import { createHash } from 'node:crypto';
import { memorySkillFiles, SkillCatalog } from '@modelcontextprotocol/server/ext/skills';
import type { AppDatabase } from '#lib/db/client.ts';
import { connectorSkillFiles, skillNames } from '#lib/domain/skills.ts';

/**
 * The audit skills over MCP (#254), through the official Skills extension (`io.modelcontextprotocol/skills`,
 * SEP-2640): each connector skill as `skill://<name>/SKILL.md` with its references and report templates,
 * listed with SHA-256 digests and sizes, and read with `resources/read`. The same files the Settings,
 * Skills download gives, so an admin's edit is what clients load (its digest changes with it). The prompts
 * stay for clients without the extension (Claude's, today).
 */
let cached: { key: string; catalog: Promise<SkillCatalog> } | null = null;

/** Every connector skill's files, keyed by path under the skills root. */
export function skillFiles(app: AppDatabase): Record<string, Uint8Array> {
	const out: Record<string, Uint8Array> = {};
	for (const name of skillNames())
		for (const f of connectorSkillFiles(app, name)) out[f.path] = new Uint8Array(f.content);
	return out;
}

/** The catalog of this instance's skills, built again only when a file changes. */
export function skillCatalog(app: AppDatabase): Promise<SkillCatalog> {
	const files = skillFiles(app);
	const hash = createHash('sha256');
	for (const p of Object.keys(files).sort()) hash.update(p).update('\0').update(files[p]!).update('\0');
	const key = hash.digest('hex');
	if (cached?.key !== key)
		cached = {
			key,
			catalog: SkillCatalog.load(memorySkillFiles(files), {
				// What a skill says can change with an admin's edit: private, and reused for a minute at most.
				cacheHint: { ttlMs: 60_000, cacheScope: 'private' },
				strict: true
			})
		};
	return cached.catalog;
}
