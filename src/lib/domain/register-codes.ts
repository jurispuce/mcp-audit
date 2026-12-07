import type { AppDatabase } from '#lib/db/client.ts';
import type { Row } from './write';

/**
 * The evidence register (#163): every piece of evidence gets an ID a reader can ask to see, as the
 * report cites it. Documents DOC-nn; system records, exports, screenshots and technical tests SYS-nn;
 * interviews ITV-nn; on-site observations OBV-nn. INT-nn stays for internal requirements and OBS for the
 * observation grade. Given at creation per engagement and never reused.
 */
export type RegisterPrefix = 'DOC' | 'SYS' | 'ITV' | 'OBV';

export const REGISTER_LABELS: Record<RegisterPrefix, string> = {
	DOC: 'Document',
	SYS: 'System record or test',
	ITV: 'Interview',
	OBV: 'Observation on site'
};

const SYSTEM_FILE = /\.(png|jpe?g|gif|webp|bmp|heic|heif|tiff?|csv|tsv|xlsx?|json|log|txt\.log)$/i;
const SYSTEM_KINDS = new Set(['evidence', 'record']);

/** Which register a document belongs to: screenshots, exports and records are system evidence. */
export function artifactPrefix(row: Row): RegisterPrefix | null {
	if (row.kind === 'generated_report') return null;
	const mime = String(row.mime_type ?? '');
	if (SYSTEM_KINDS.has(String(row.kind ?? ''))) return 'SYS';
	if (mime.startsWith('image/') || /spreadsheet|csv|excel/.test(mime)) return 'SYS';
	if (SYSTEM_FILE.test(String(row.filename ?? ''))) return 'SYS';
	return 'DOC';
}

/** Which register an event's own evidence belongs to; none for meetings and document reviews. */
export function eventPrefix(format: unknown): RegisterPrefix | null {
	switch (String(format ?? '')) {
		case 'interview':
			return 'ITV';
		case 'site_visit':
		case 'walkthrough':
			return 'OBV';
		case 'technical_test':
			return 'SYS';
		default:
			return null;
	}
}

/** The next ID of a register in an engagement, across documents and events: "DOC-07". */
export function nextRegisterCode(app: AppDatabase, engagementId: string, prefix: RegisterPrefix): string {
	const like = `${prefix}-%`;
	const from = prefix.length + 2;
	const row = app.sqlite
		.prepare(
			`SELECT max(n) AS n FROM (
			   SELECT CAST(substr(register_code, ${from}) AS INTEGER) AS n FROM artifact WHERE engagement_id = ? AND register_code LIKE ?
			   UNION ALL
			   SELECT CAST(substr(register_code, ${from}) AS INTEGER) AS n FROM event WHERE engagement_id = ? AND register_code LIKE ?
			 )`
		)
		.get(engagementId, like, engagementId, like) as { n: number | null };
	return `${prefix}-${String((row.n ?? 0) + 1).padStart(2, '0')}`;
}

/** F-01, F-02, … for findings, per engagement, never reused. */
export function nextFindingCode(app: AppDatabase, engagementId: string): string {
	const row = app.sqlite
		.prepare(
			`SELECT max(CAST(substr(ref_code, 3) AS INTEGER)) AS n FROM finding WHERE engagement_id = ? AND ref_code LIKE 'F-%'`
		)
		.get(engagementId) as { n: number | null };
	return `F-${String((row.n ?? 0) + 1).padStart(2, '0')}`;
}
