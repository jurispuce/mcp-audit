import type { AppDatabase } from '#lib/db/client.ts';
import {
	COLOUR_KEYS,
	contrastProblems,
	DEFAULT_STYLE,
	isHex,
	normaliseStyle,
	TONES,
	type FontChoice,
	type ReportStyle
} from '#lib/reports/style.ts';
import { readSetting, saveSetting } from './app-settings';
import { ValidationError } from './errors';
import { requireHuman } from './guards';
import type { Actor } from './write';

/**
 * The report style of this instance (#239): admins set it on Settings, Report style; every report
 * renderer reads it. An instance setting, not audit data: stored in `app_setting` with who changed it
 * and when, and in every backup of the database.
 */
const KEY = 'report_style';
/** The largest logo, in bytes. */
export const LOGO_LIMIT = 300 * 1024;

export interface StoredStyle {
	style: ReportStyle;
	updatedBy: string | null;
	updatedAt: string | null;
}

export function readReportStyle(app: AppDatabase): ReportStyle {
	return readStoredStyle(app).style;
}

export function readStoredStyle(app: AppDatabase): StoredStyle {
	const v = readSetting<{ style?: unknown; updatedBy?: string; updatedAt?: string } | null>(app, KEY, null);
	return {
		style: normaliseStyle(v?.style ?? DEFAULT_STYLE),
		updatedBy: v?.updatedBy ?? null,
		updatedAt: v?.updatedAt ?? null
	};
}

export interface StyleInput {
	colours?: Partial<Record<(typeof COLOUR_KEYS)[number], string>>;
	tones?: Partial<Record<(typeof TONES)[number], string>>;
	striped?: boolean;
	bodyFont?: string;
	headingFont?: string;
	/** A new logo; null removes it; undefined keeps the one there is. */
	logo?: { mime: string; bytes: Uint8Array } | null;
}

/**
 * Save the style. Every colour must be #rrggbb, and the pairs a reader reads must pass WCAG AA
 * contrast; a failing pair is refused with what fails. A person only.
 */
export function saveReportStyle(
	app: AppDatabase,
	actor: Actor,
	input: StyleInput,
	who: string,
	now = new Date()
): ReportStyle {
	requireHuman(actor, 'Changing the report style');
	const current = readReportStyle(app);
	const next: ReportStyle = { ...current, tones: { ...current.tones } };
	const fields: Record<string, string> = {};
	for (const k of COLOUR_KEYS) {
		const v = input.colours?.[k];
		if (v === undefined) continue;
		if (!isHex(v)) fields[k] = 'A colour as #rrggbb';
		else next[k] = v.toLowerCase();
	}
	for (const t of TONES) {
		const v = input.tones?.[t];
		if (v === undefined) continue;
		if (!isHex(v)) fields[`tone_${t}`] = 'A colour as #rrggbb';
		else next.tones[t] = v.toLowerCase();
	}
	if (Object.keys(fields).length) throw new ValidationError('Give each colour as #rrggbb.', fields);
	if (input.striped !== undefined) next.striped = input.striped;
	const font = (f: string | undefined, d: FontChoice): FontChoice =>
		f === undefined ? d : f === 'sans' || f === 'serif' ? f : badFont();
	next.bodyFont = font(input.bodyFont, next.bodyFont);
	next.headingFont = font(input.headingFont, next.headingFont);
	if (input.logo === null) next.logo = null;
	else if (input.logo) next.logo = logoUri(input.logo.mime, input.logo.bytes);
	const problems = contrastProblems(next);
	if (problems.length)
		throw new ValidationError(`Some colours are hard to read: ${problems.join(' ')}`, {
			contrast: 'Too low'
		});
	saveSetting(app, KEY, { style: next, updatedBy: who, updatedAt: now.toISOString() }, now);
	return next;
}

function badFont(): never {
	throw new ValidationError('Choose sans-serif or serif.');
}

/** Back to the app's own style, logo removed. A person only. */
export function resetReportStyle(app: AppDatabase, actor: Actor, who: string, now = new Date()): ReportStyle {
	requireHuman(actor, 'Changing the report style');
	saveSetting(app, KEY, { style: DEFAULT_STYLE, updatedBy: who, updatedAt: now.toISOString() }, now);
	return DEFAULT_STYLE;
}

/**
 * A logo as a data: URI: PNG, JPEG or SVG, at most LOGO_LIMIT bytes. The file's own bytes decide its
 * type, not the name. An SVG is refused when it could run code or fetch anything (scripts, event
 * handlers, foreign objects, links outside the file, entities).
 */
export function logoUri(mime: string, bytes: Uint8Array): string {
	if (!bytes.length) throw new ValidationError('The logo file is empty.');
	if (bytes.length > LOGO_LIMIT)
		throw new ValidationError(`The logo is ${Math.round(bytes.length / 1024)} KB; at most 300 KB.`);
	const b64 = Buffer.from(bytes).toString('base64');
	const head = Array.from(bytes.slice(0, 8));
	if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47)
		return `data:image/png;base64,${b64}`;
	if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return `data:image/jpeg;base64,${b64}`;
	const text = Buffer.from(bytes).toString('utf8');
	if (
		/<svg[\s>]/i.test(text) &&
		(mime === 'image/svg+xml' || /^\s*(<\?xml[^>]*>\s*)?(<!--[^]*?-->\s*)*<svg/i.test(text))
	) {
		const unsafe = [
			/<script/i,
			/<foreignObject/i,
			/<!ENTITY/i,
			/<!DOCTYPE/i,
			/\son[a-z]+\s*=/i,
			/javascript:/i,
			/(?:xlink:)?href\s*=\s*["']\s*(?!#)/i,
			/url\(\s*["']?\s*(?!#)/i,
			/@import/i
		];
		if (unsafe.some((r) => r.test(text)))
			throw new ValidationError(
				'This SVG has scripts, links or other content that could run or load something. Upload a PNG, or a plain SVG.'
			);
		return `data:image/svg+xml;base64,${b64}`;
	}
	throw new ValidationError('Upload the logo as PNG, JPEG or SVG.');
}
