import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import type { AppDatabase } from '#lib/db/client.ts';
import { createTestDatabase } from '#lib/db/test-db.ts';
import { markdownToDocx, markdownToPdf } from '#lib/reports/render.ts';
import { findingsReportHtml } from '#lib/reports/html.ts';
import { contrast, contrastProblems, DEFAULT_STYLE, normaliseStyle } from '#lib/reports/style.ts';
import { ForbiddenError, ValidationError } from './errors';
import { logoUri, readReportStyle, readStoredStyle, resetReportStyle, saveReportStyle } from './report-style';
import { createFirstAdmin } from './users';
import type { Actor } from './write';

/** A 1×1 PNG. */
const PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
	'base64'
);
const svg = (body: string) =>
	new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`);

let app: AppDatabase;
let admin: Actor;
let ai: Actor;
beforeEach(async () => {
	app = createTestDatabase();
	const a = await createFirstAdmin(app, {
		name: 'Ada',
		email: 'ada@example.test',
		password: 'correct horse battery'
	});
	admin = { userId: a.id, channel: 'ui' };
	ai = { userId: a.id, channel: 'mcp', agent: 'Claude' };
});
afterEach(() => app.close());

describe('report style (#239)', () => {
	it('starts readable, and refuses colours a reader cannot read', () => {
		expect(contrastProblems(DEFAULT_STYLE)).toEqual([]);
		expect(contrast('#000000', '#ffffff')).toBeCloseTo(21);
		expect(readReportStyle(app)).toEqual(DEFAULT_STYLE);
		expect(normaliseStyle({ accent: 'red', bodyFont: 'comic', tones: { ok: '#00AA00' } })).toMatchObject({
			accent: DEFAULT_STYLE.accent,
			bodyFont: 'sans',
			tones: { ok: '#00aa00' }
		});

		expect(() => saveReportStyle(app, admin, { colours: { accent: 'blue' } }, 'Ada')).toThrow(
			ValidationError
		);
		expect(() =>
			saveReportStyle(
				app,
				admin,
				{ colours: { tableHeaderBg: '#222222', tableHeaderText: '#333333' } },
				'Ada'
			)
		).toThrow(/Table header text on its background: 1\.\d to 1/);
		expect(() => saveReportStyle(app, ai, { colours: { accent: '#003366' } }, 'Claude')).toThrow(
			ForbiddenError
		);

		const at = new Date('2026-12-11T10:00:00Z');
		saveReportStyle(
			app,
			admin,
			{ colours: { accent: '#003366', heading: '#0B3D2E' }, headingFont: 'serif', striped: false },
			'Ada',
			at
		);
		expect(readStoredStyle(app)).toMatchObject({
			style: { accent: '#003366', heading: '#0b3d2e', headingFont: 'serif', striped: false },
			updatedBy: 'Ada',
			updatedAt: at.toISOString()
		});
		resetReportStyle(app, admin, 'Ada');
		expect(readReportStyle(app)).toEqual(DEFAULT_STYLE);
	});

	it('takes a PNG, JPEG or plain SVG logo by its bytes, and refuses anything that could run or load', () => {
		expect(logoUri('image/png', PNG)).toMatch(/^data:image\/png;base64,/);
		expect(logoUri('application/octet-stream', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toMatch(
			/^data:image\/jpeg;base64,/
		);
		expect(logoUri('image/svg+xml', svg('<rect width="10" height="10" fill="#123456"/>'))).toMatch(
			/^data:image\/svg\+xml;base64,/
		);
		for (const bad of [
			'<script>alert(1)</script>',
			'<rect onload="x()"/>',
			'<foreignObject><div/></foreignObject>',
			'<image href="https://example.com/x.png"/>',
			'<a xlink:href="javascript:alert(1)"><rect/></a>',
			'<rect style="fill:url(https://example.com/f)"/>'
		])
			expect(() => logoUri('image/svg+xml', svg(bad)), bad).toThrow(/could run or load/);
		expect(() => logoUri('image/png', new TextEncoder().encode('not an image'))).toThrow(/PNG, JPEG or SVG/);
		expect(() => logoUri('image/png', new Uint8Array(301 * 1024).fill(1))).toThrow(/at most 300 KB/);
	});

	it('reaches every renderer: HTML, PDF and Word', async () => {
		const style = saveReportStyle(
			app,
			admin,
			{
				colours: { heading: '#0b3d2e', tableHeaderBg: '#0b3d2e', tableHeaderText: '#ffffff' },
				bodyFont: 'serif',
				logo: { mime: 'image/png', bytes: PNG }
			},
			'Ada'
		);
		const md =
			'# Report\n\n## 1. Part\n\n| ID | Requirement |\n| --- | --- |\n| R-01 | Access |\n| R-02 | Backups |\n';

		const html = findingsReportHtml({
			markdown: md,
			language: 'en',
			overview: { verdict: 'Fine.', results: [], rows: [] },
			style,
			words: {
				overview: 'Overview',
				contents: 'Contents',
				verdict: 'Verdict',
				byResult: 'By result',
				bySource: 'By criteria',
				byPriority: 'By priority',
				requirements: 'Requirements',
				result: 'Result',
				noPriority: 'None',
				showAll: 'Show all',
				showing: (n, of) => `Showing ${n} of ${of}`,
				filtered: (w) => `Filtered: ${w}`,
				citedBy: 'Cited by',
				top: 'Top',
				priorityLabel: 'Priority',
				figures: { requirements: 'R', concluded: 'C', findings: 'F', nonconformities: 'N' },
				columns: { finding: 'Finding', requirement: 'Requirement', source: 'Source' },
				priorities: ['High', 'Medium', 'Low']
			}
		});
		expect(html).toContain('--heading:#0b3d2e');
		expect(html).toContain('--th-bg:#0b3d2e');
		expect(html).toContain('--body-font:Georgia');
		expect(html).toMatch(/<img class="logo" src="data:image\/png;base64,/);

		const docx = await JSZip.loadAsync(await markdownToDocx(md, { title: 'Report', style }));
		const xml = await docx.file('word/document.xml')!.async('string');
		expect(xml).toContain('w:fill="0B3D2E"');
		expect(xml).toContain('w:color w:val="0B3D2E"');
		expect(Object.keys(docx.files).some((f) => f.startsWith('word/media/'))).toBe(true);
		expect(await docx.file('word/styles.xml')!.async('string')).toContain('Georgia');

		const plain = await markdownToPdf(md, { title: 'Report' });
		const styled = await markdownToPdf(md, { title: 'Report', style });
		expect(styled.toString('latin1')).toContain('/Subtype /Image');
		expect(plain.toString('latin1')).not.toContain('/Subtype /Image');
		expect(styled.toString('latin1')).toMatch(/IBMPlexSerif/);
	});
});
