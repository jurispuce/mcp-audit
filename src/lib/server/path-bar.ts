import type { Cookies } from '@sveltejs/kit';
import { engagementOverview } from '#lib/domain/overview.ts';
import type { AppDatabase } from '#lib/db/client.ts';
import type { PathProgress } from '#lib/guide/content.ts';

/**
 * The path bar (#115) on an engagement's screens: the audit path's progress, and whether this browser
 * keeps the bar folded. The fold is a cookie with nothing in it but "folded".
 */
export const PATH_BAR_COOKIE = 'mcpa_pathbar';

export interface PathBar {
	path: PathProgress;
	folded: boolean;
}

export function pathBar(app: AppDatabase, engagementId: string, cookies: Cookies): PathBar {
	return {
		path: engagementOverview(app, engagementId).path,
		folded: cookies.get(PATH_BAR_COOKIE) === 'folded'
	};
}

/** Fold or unfold the bar for this browser. */
export function setPathBarFolded(cookies: Cookies, folded: boolean, secure: boolean): void {
	if (folded)
		cookies.set(PATH_BAR_COOKIE, 'folded', {
			path: '/',
			httpOnly: true,
			sameSite: 'lax',
			secure,
			maxAge: 60 * 60 * 24 * 365
		});
	else cookies.delete(PATH_BAR_COOKIE, { path: '/' });
}
