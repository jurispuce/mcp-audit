import type { AppDatabase } from '#lib/db/client.ts';
import { migrationStatus, type MigrationStatus } from '#lib/db/migrate.ts';
import { APP_BUILD, APP_BUILT, APP_VERSION } from '#lib/version.ts';

export interface SystemStatus {
	status: 'ok' | 'error';
	version: string;
	/** The commit and day the image was built, when the build set them (#153). */
	build: string | null;
	built: string | null;
	database: 'ok' | 'error';
	migrations: MigrationStatus | null;
	error?: string;
}

/** What /health reports: app version, whether the database answers, and migration state. */
export function systemStatus(app: AppDatabase): SystemStatus {
	try {
		app.sqlite.prepare('SELECT 1').get();
		const migrations = migrationStatus(app.sqlite);
		return {
			status: migrations.pending === 0 ? 'ok' : 'error',
			version: APP_VERSION,
			build: APP_BUILD || null,
			built: APP_BUILT || null,
			database: 'ok',
			migrations
		};
	} catch (e) {
		return {
			status: 'error',
			version: APP_VERSION,
			build: APP_BUILD || null,
			built: APP_BUILT || null,
			database: 'error',
			migrations: null,
			error: e instanceof Error ? e.message : String(e)
		};
	}
}
