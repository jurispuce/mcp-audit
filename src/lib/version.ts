/** App version: set at build time through the APP_VERSION build argument, otherwise "dev". */
export const APP_VERSION: string = process.env.APP_VERSION?.trim() || 'dev';

/** The commit the image was built from (APP_BUILD, short hash), empty when not set (#153). */
export const APP_BUILD: string = process.env.APP_BUILD?.trim() || '';

/** The day the image was built (APP_BUILT, yyyy-mm-dd), empty when not set (#153). */
export const APP_BUILT: string = process.env.APP_BUILT?.trim() || '';

/** One line for people: "v1.2.4 · build 2b16846 · 2026-12-07", leaving out what is not set. */
export function versionLine(version = APP_VERSION, build = APP_BUILD, built = APP_BUILT): string {
	const parts = [version];
	// A version made from the commit already names it ("2b16846", "v1.2.3-2-g2b16846").
	if (build && !version.includes(build)) parts.push(`build ${build}`);
	if (built) parts.push(built);
	return parts.join(' · ');
}
