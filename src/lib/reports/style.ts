/**
 * How this instance's reports look (#239): the logo, the fonts and the colours, applied to the
 * findings report (HTML, PDF, DOCX), the audit plan and the post-event reports. Pure, so the settings
 * preview uses the same rules as the renderers.
 */
export type FontChoice = 'sans' | 'serif';
export type Tone = 'ok' | 'info' | 'warn' | 'danger' | 'neutral';

export interface ReportStyle {
	/** Links, the verdict bar and other accents. */
	accent: string;
	heading: string;
	/** Body text. */
	text: string;
	tableHeaderBg: string;
	tableHeaderText: string;
	tableBorder: string;
	/** Every other row shaded with this colour, or not at all. */
	striped: boolean;
	stripe: string;
	/** The grade colours, by the tone of the finding scale value. */
	tones: Record<Tone, string>;
	bodyFont: FontChoice;
	headingFont: FontChoice;
	/** A data: URI (PNG, JPEG or SVG), or null. */
	logo: string | null;
}

export const DEFAULT_STYLE: ReportStyle = {
	accent: '#1f5fbf',
	heading: '#111417',
	text: '#1a1d23',
	tableHeaderBg: '#eef1f4',
	tableHeaderText: '#111417',
	tableBorder: '#bbbbbb',
	striped: true,
	stripe: '#f7f8fa',
	tones: { ok: '#1e7a46', info: '#1f5fbf', warn: '#a86400', danger: '#b3261e', neutral: '#5f6673' },
	bodyFont: 'sans',
	headingFont: 'sans',
	logo: null
};

/** Every colour of a style, by its key, for forms and checks. */
export const COLOUR_KEYS = [
	'accent',
	'heading',
	'text',
	'tableHeaderBg',
	'tableHeaderText',
	'tableBorder',
	'stripe'
] as const;
export const TONES: Tone[] = ['ok', 'info', 'warn', 'danger', 'neutral'];

const HEX = /^#[0-9a-f]{6}$/i;
export const isHex = (v: unknown): v is string => typeof v === 'string' && HEX.test(v);

/** WCAG relative luminance of #rrggbb. */
function luminance(hex: string): number {
	const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
	const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
	return 0.2126 * lin(r!) + 0.7152 * lin(g!) + 0.0722 * lin(b!);
}

/** The WCAG contrast ratio of two #rrggbb colours, 1 to 21. */
export function contrast(a: string, b: string): number {
	const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
	return (x! + 0.05) / (y! + 0.05);
}

/**
 * The colour pairs a reader must be able to read (WCAG AA: 4.5 for text, 3 for headings and borders
 * of large text), each with what fails in words. Reports print on white.
 */
export function contrastProblems(s: ReportStyle): string[] {
	const white = '#ffffff';
	const pairs: [string, string, number, string][] = [
		[s.text, white, 4.5, 'Body text on white'],
		[s.heading, white, 3, 'Headings on white'],
		[s.accent, white, 4.5, 'Links on white'],
		[s.tableHeaderText, s.tableHeaderBg, 4.5, 'Table header text on its background'],
		[s.text, s.striped ? s.stripe : white, 4.5, 'Body text on striped rows'],
		...TONES.map(
			(t) =>
				[s.tones[t], white, 4.5, `The ${TONE_LABEL[t].toLowerCase()} grade colour on white`] as [
					string,
					string,
					number,
					string
				]
		)
	];
	return pairs
		.filter(([a, b, min]) => contrast(a, b) < min)
		.map(
			([a, b, min, what]) => `${what}: ${contrast(a, b).toFixed(1)} to 1, at least ${min} to 1 is needed.`
		);
}

export const TONE_LABEL: Record<Tone, string> = {
	ok: 'Conforms',
	info: 'Observations and improvements',
	warn: 'Minor and Not verified',
	danger: 'Major',
	neutral: 'Not concluded and Excluded'
};

export const FONT_LABEL: Record<FontChoice, string> = { sans: 'Sans-serif', serif: 'Serif' };
/** In the HTML report and the preview: the reader's fonts, as close as they come. */
export const FONT_STACK: Record<FontChoice, string> = {
	sans: 'system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif',
	serif: 'Georgia,"Times New Roman",Times,serif'
};
/** In Word: fonts every reader has. */
export const DOCX_FONT: Record<FontChoice, string> = { sans: 'Arial', serif: 'Georgia' };

/** A style read from storage or a form: unknown or invalid values fall back to the default. */
export function normaliseStyle(v: unknown): ReportStyle {
	const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
	const tones = (o.tones && typeof o.tones === 'object' ? o.tones : {}) as Record<string, unknown>;
	const font = (f: unknown, d: FontChoice): FontChoice => (f === 'sans' || f === 'serif' ? f : d);
	const out: ReportStyle = {
		...DEFAULT_STYLE,
		tones: { ...DEFAULT_STYLE.tones },
		striped: typeof o.striped === 'boolean' ? o.striped : DEFAULT_STYLE.striped,
		bodyFont: font(o.bodyFont, DEFAULT_STYLE.bodyFont),
		headingFont: font(o.headingFont, DEFAULT_STYLE.headingFont),
		logo: typeof o.logo === 'string' && o.logo.startsWith('data:image/') ? o.logo : null
	};
	for (const k of COLOUR_KEYS) if (isHex(o[k])) out[k] = (o[k] as string).toLowerCase();
	for (const t of TONES) if (isHex(tones[t])) out.tones[t] = (tones[t] as string).toLowerCase();
	return out;
}

/** The logo as bytes, for PDF and Word, which take PNG and JPEG only. */
export function rasterLogo(s: ReportStyle): { type: 'png' | 'jpg'; data: Buffer } | null {
	const m = (s.logo ?? '').match(/^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/);
	if (!m) return null;
	return { type: m[1] === 'png' ? 'png' : 'jpg', data: Buffer.from(m[2]!, 'base64') };
}

/** The CSS custom properties of a style, for the HTML report and the preview. */
export function styleVars(s: ReportStyle): string {
	return [
		`--accent:${s.accent}`,
		`--info:${s.tones.info}`,
		`--ok:${s.tones.ok}`,
		`--warn:${s.tones.warn}`,
		`--danger:${s.tones.danger}`,
		`--neutral:${s.tones.neutral}`,
		`--heading:${s.heading}`,
		`--ink:${s.text}`,
		`--th-bg:${s.tableHeaderBg}`,
		`--th-ink:${s.tableHeaderText}`,
		`--border:${s.tableBorder}`,
		`--stripe:${s.striped ? s.stripe : 'transparent'}`,
		`--body-font:${FONT_STACK[s.bodyFont]}`,
		`--heading-font:${FONT_STACK[s.headingFont]}`
	].join(';');
}
