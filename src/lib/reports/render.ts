import { createRequire } from 'node:module';
import path from 'node:path';
import {
	AlignmentType,
	BorderStyle,
	Document,
	Header,
	HeadingLevel,
	ImageRun,
	Packer,
	Paragraph,
	ShadingType,
	Table,
	TableCell,
	TableRow,
	TextRun,
	WidthType
} from 'docx';
import { Marked, type Token, type Tokens } from 'marked';
import PDFDocument from 'pdfkit';
import { DEFAULT_STYLE, DOCX_FONT, rasterLogo, type ReportStyle } from './style';

/**
 * One Markdown source, three outputs: HTML for the preview, DOCX and PDF for the auditee. Supports
 * what the report templates use: headings, paragraphs with bold and italics, bullet lists, tables.
 * Used by the audit plan (#50), post-event report (#56) and findings report (#59).
 */

const escapeHtml = (s: string) =>
	s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const marked = new Marked({
	gfm: true,
	renderer: {
		// Raw HTML in a report is shown as text, never rendered.
		html: ({ text }) => escapeHtml(text),
		link: ({ text }) => escapeHtml(text)
	}
});

export function markdownToHtml(source: string): string {
	return marked.parse(source, { async: false }) as string;
}

interface Run {
	text: string;
	bold?: boolean;
	italic?: boolean;
}

/** Flatten inline tokens to styled text runs. */
function runs(tokens: Token[] | undefined, style: Omit<Run, 'text'> = {}): Run[] {
	const out: Run[] = [];
	for (const t of tokens ?? []) {
		switch (t.type) {
			case 'strong':
				out.push(...runs((t as Tokens.Strong).tokens, { ...style, bold: true }));
				break;
			case 'em':
				out.push(...runs((t as Tokens.Em).tokens, { ...style, italic: true }));
				break;
			case 'text':
				if ((t as Tokens.Text).tokens?.length) out.push(...runs((t as Tokens.Text).tokens, style));
				else out.push({ text: decode((t as Tokens.Text).text), ...style });
				break;
			case 'escape':
				out.push({ text: (t as Tokens.Escape).text, ...style });
				break;
			case 'codespan':
				out.push({ text: decode((t as Tokens.Codespan).text), ...style });
				break;
			case 'br':
				out.push({ text: '\n', ...style });
				break;
			case 'link':
				out.push(...runs((t as Tokens.Link).tokens, style));
				break;
			default:
				if ('text' in t) out.push({ text: decode(String(t.text)), ...style });
		}
	}
	return out;
}

const decode = (s: string) =>
	s.replace(
		/&(amp|lt|gt|quot|#39);/g,
		(_, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[e]!
	);

const plain = (rs: Run[]) => rs.map((r) => r.text).join('');

/** Styled runs split at line breaks, one list of runs per line. */
function splitLines(rs: Run[]): Run[][] {
	const lines: Run[][] = [[]];
	for (const r of rs) {
		r.text.split('\n').forEach((p, i) => {
			if (i > 0) lines.push([]);
			if (p) lines[lines.length - 1]!.push({ ...r, text: p });
		});
	}
	return lines.filter((l) => l.length);
}

// ---- DOCX

export async function markdownToDocx(
	source: string,
	options: { title: string; language?: string; style?: ReportStyle }
): Promise<Buffer> {
	const st = options.style ?? DEFAULT_STYLE;
	const hex = (c: string) => c.replace('#', '').toUpperCase();
	const tokens = marked.lexer(source);
	const children: (Paragraph | Table)[] = [];
	const textRuns = (rs: Run[], extra: { size?: number; color?: string; font?: string } = {}) =>
		rs.map(
			(r) => new TextRun({ text: r.text, bold: r.bold, italics: r.italic, color: hex(st.text), ...extra })
		);
	const border = { style: BorderStyle.SINGLE, size: 4, color: hex(st.tableBorder) };
	// The logo (#239): on the cover, and small in the header of every page.
	const logo = rasterLogo(st);
	const size = logo ? imageSize(logo.data) : null;
	const logoRun = (h: number) =>
		logo && size
			? new ImageRun({
					type: logo.type,
					data: logo.data,
					transformation: { width: Math.round((size.w / size.h) * h), height: h }
				})
			: null;
	const cover = logoRun(48);
	if (cover) children.push(new Paragraph({ children: [cover], spacing: { after: 200 } }));

	for (const t of tokens) {
		if (t.type === 'heading') {
			const h = t as Tokens.Heading;
			const level = [
				HeadingLevel.TITLE,
				HeadingLevel.HEADING_1,
				HeadingLevel.HEADING_2,
				HeadingLevel.HEADING_3
			][Math.min(h.depth, 4) - 1];
			children.push(
				new Paragraph({
					heading: level,
					children: textRuns(runs(h.tokens), { color: hex(st.heading), font: DOCX_FONT[st.headingFont] })
				})
			);
		} else if (t.type === 'paragraph') {
			// Lines of "**Label:** value" stay separate lines, as in the template.
			for (const l of splitLines(runs((t as Tokens.Paragraph).tokens)))
				children.push(new Paragraph({ children: textRuns(l), spacing: { after: 80 } }));
		} else if (t.type === 'list') {
			for (const item of (t as Tokens.List).items)
				children.push(
					new Paragraph({
						bullet: { level: 0 },
						children: textRuns(runs(item.tokens.flatMap((x) => ('tokens' in x && x.tokens ? x.tokens : [x]))))
					})
				);
		} else if (t.type === 'table') {
			const tb = t as Tokens.Table;
			const cell = (rs: Run[], header: boolean, striped = false) =>
				new TableCell({
					children: [
						new Paragraph({
							children: textRuns(header ? rs.map((r) => ({ ...r, bold: true })) : rs, {
								size: 18,
								...(header ? { color: hex(st.tableHeaderText) } : {})
							})
						})
					],
					shading: header
						? { type: ShadingType.CLEAR, color: 'auto', fill: hex(st.tableHeaderBg) }
						: striped
							? { type: ShadingType.CLEAR, color: 'auto', fill: hex(st.stripe) }
							: undefined,
					borders: { top: border, bottom: border, left: border, right: border }
				});
			children.push(
				new Table({
					width: { size: 100, type: WidthType.PERCENTAGE },
					rows: [
						new TableRow({ tableHeader: true, children: tb.header.map((h) => cell(runs(h.tokens), true)) }),
						...tb.rows.map(
							(row, n) =>
								new TableRow({
									children: row.map((c) => cell(runs(c.tokens), false, st.striped && n % 2 === 1))
								})
						)
					]
				}),
				new Paragraph({ children: [] })
			);
		} else if (t.type === 'hr') {
			children.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun('—')] }));
		}
	}
	const doc = new Document({
		title: options.title,
		creator: 'mcp-audit',
		styles: { default: { document: { run: { font: DOCX_FONT[st.bodyFont], size: 21 } } } },
		sections: [
			{
				...(logo
					? {
							headers: {
								default: new Header({
									children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [logoRun(24)!] })]
								})
							},
							properties: { titlePage: true }
						}
					: {}),
				children
			}
		]
	});
	return Packer.toBuffer(doc);
}

// ---- PDF

const require = createRequire(import.meta.url);
function fontPath(file: string): string {
	const pkg = file.startsWith('IBMPlexSerif') ? '@ibm/plex-serif' : '@ibm/plex-sans';
	return path.join(path.dirname(require.resolve(`${pkg}/package.json`)), 'fonts', 'complete', 'woff', file);
}
/** The embedded font files of a choice (#239): IBM Plex, which covers Latvian and the other EU scripts. */
const PDF_FONT = {
	sans: {
		regular: 'IBMPlexSans-Regular.woff',
		bold: 'IBMPlexSans-SemiBold.woff',
		italic: 'IBMPlexSans-Italic.woff'
	},
	serif: {
		regular: 'IBMPlexSerif-Regular.woff',
		bold: 'IBMPlexSerif-SemiBold.woff',
		italic: 'IBMPlexSerif-Italic.woff'
	}
} as const;

/** Width and height of a PNG or JPEG, from its header. */
export function imageSize(b: Buffer): { w: number; h: number } | null {
	if (b[0] === 0x89 && b.length > 24) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
	let i = 2;
	while (b[0] === 0xff && i + 9 < b.length) {
		if (b[i] !== 0xff) return null;
		const marker = b[i + 1]!;
		const len = b.readUInt16BE(i + 2);
		if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
			return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
		i += 2 + len;
	}
	return null;
}

export function markdownToPdf(
	source: string,
	options: { title: string; language?: string; style?: ReportStyle }
): Promise<Buffer> {
	const st = options.style ?? DEFAULT_STYLE;
	const tokens = marked.lexer(source);
	const doc = new PDFDocument({
		size: 'A4',
		margin: 50,
		info: { Title: options.title, Creator: 'mcp-audit' },
		lang: options.language,
		bufferPages: true
	});
	const body = PDF_FONT[st.bodyFont];
	doc.registerFont('regular', fontPath(body.regular));
	doc.registerFont('bold', fontPath(body.bold));
	doc.registerFont('italic', fontPath(body.italic));
	doc.registerFont('heading', fontPath(PDF_FONT[st.headingFont].bold));
	// The logo on the cover (#239); small in the header of the other pages, below.
	const logo = rasterLogo(st);
	if (logo) {
		doc.image(logo.data, 50, 40, { fit: [180, 44] });
		doc.y = 96;
	}
	const chunks: Buffer[] = [];
	doc.on('data', (c: Buffer) => chunks.push(c));
	const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
	const width = doc.page.width - 100;
	const fontOf = (r: Run) => (r.bold ? 'bold' : r.italic ? 'italic' : 'regular');

	const writeRuns = (rs: Run[], size: number, opts: PDFKit.Mixins.TextOptions = {}) => {
		const list = rs.length ? rs : [{ text: '' }];
		list.forEach((r, i) => {
			doc
				.font(fontOf(r))
				.fontSize(size)
				.fillColor(st.text)
				.text(r.text, { ...opts, continued: i < list.length - 1 });
		});
	};

	// What leads into a table (a heading, a "**Label:**" line) keeps with it: never alone at a page's foot.
	const leadsIntoTable = (i: number) =>
		tokens.slice(i + 1).find((x) => x.type !== 'space')?.type === 'table' &&
		(tokens[i]!.type === 'heading' || tokens[i]!.type === 'paragraph');
	for (const [i, t] of tokens.entries()) {
		if (leadsIntoTable(i) && doc.y > doc.page.height - 60 - 90) doc.addPage();
		if (t.type === 'heading') {
			const h = t as Tokens.Heading;
			const size = [20, 15, 12.5, 11][Math.min(h.depth, 4) - 1]!;
			doc.moveDown(h.depth === 1 ? 0 : 0.6);
			doc
				.font('heading')
				.fontSize(size)
				.fillColor(st.heading)
				.text(plain(runs(h.tokens)), { width });
			doc.moveDown(0.3);
		} else if (t.type === 'paragraph') {
			// Lines of "**Label:** value" stay separate lines, as in the DOCX (#232).
			for (const line of splitLines(runs((t as Tokens.Paragraph).tokens)))
				writeRuns(line, 10.5, { width, lineGap: 2 });
			doc.moveDown(0.5);
		} else if (t.type === 'list') {
			for (const item of (t as Tokens.List).items) {
				const y = doc.y;
				doc.font('regular').fontSize(10.5).fillColor(st.text).text('•', 58, y, { lineBreak: false });
				// The item's text starts after the bullet, not on it (#232).
				doc.x = 70;
				doc.y = y;
				writeRuns(runs(item.tokens.flatMap((x) => ('tokens' in x && x.tokens ? x.tokens : [x]))), 10.5, {
					width: width - 20,
					indent: 0,
					lineGap: 2
				});
				doc.x = 50;
			}
			doc.x = 50;
			doc.moveDown(0.5);
		} else if (t.type === 'table') {
			drawTable(doc, t as Tokens.Table, width, st);
			doc.moveDown(0.8);
		}
		doc.x = 50;
	}
	// Page numbers, in the bottom margin: with the margin in place PDFKit would start a new page for each
	// footer, which left a run of empty pages at the end (#232).
	const range = doc.bufferedPageRange();
	for (let i = 0; i < range.count; i++) {
		doc.switchToPage(i);
		const bottom = doc.page.margins.bottom;
		doc.page.margins.bottom = 0;
		doc
			.font('regular')
			.fontSize(8)
			.fillColor('#6b7280')
			.text(`${options.title} · ${i + 1}/${range.count}`, 50, doc.page.height - 35, {
				width,
				align: 'center',
				lineBreak: false
			});
		doc.page.margins.bottom = bottom;
		if (logo && i > 0) doc.image(logo.data, doc.page.width - 50 - 90, 16, { fit: [90, 24], align: 'right' });
	}
	doc.end();
	return done;
}

/**
 * A table on as many pages as it needs (#232): the header repeats on each page, and a row taller than
 * the space left is split across pages instead of running off the bottom. A two-column table whose second
 * heading is empty (a finding's details, the auditee's response) is label and value: labels in bold.
 */
function drawTable(doc: PDFKit.PDFDocument, tb: Tokens.Table, width: number, st: ReportStyle) {
	const header = tb.header.map((h) => plain(runs(h.tokens)));
	const rows = tb.rows.map((r) => r.map((c) => plain(runs(c.tokens))));
	const labelled = header.length === 2 && !header[1]!.trim();
	// Column widths follow content length, within limits; a label column stays narrow.
	const weight = header.map((h, i) =>
		Math.max(h.length, ...rows.map((r) => Math.min((r[i] ?? '').length, labelled && i === 0 ? 22 : 40)), 6)
	);
	const pad = 4;
	const size = 8.5;
	const total = weight.reduce((a, b) => a + b, 0);
	// Each column at least as wide as the longest word of its heading, so headings never break mid-word.
	const least = header.map(
		(h) =>
			Math.max(...h.split(/\s+/).map((w) => doc.font('bold').fontSize(size).widthOfString(w)), 0) +
			pad * 2 +
			2
	);
	const share = weight.map((w) => (w / total) * width);
	const short = share.reduce((n, w, i) => n + Math.max(0, least[i]! - w), 0);
	const spare = share.reduce((n, w, i) => n + Math.max(0, w - least[i]!), 0);
	const widths = share.map((w, i) =>
		w < least[i]! ? least[i]! : spare ? w - ((w - least[i]!) / spare) * short : w
	);
	const bottom = () => doc.page.height - 60;
	const top = doc.page.margins.top;
	const fontFor = (font: string, i: number) => (labelled && i === 0 && font === 'regular' ? 'bold' : font);
	const heightOf = (c: string, i: number, font: string) =>
		doc
			.font(fontFor(font, i))
			.fontSize(size)
			.heightOfString(c || ' ', { width: widths[i]! - pad * 2 });
	const rowHeight = (cells: string[], font: string) =>
		Math.max(...cells.map((c, i) => heightOf(c, i, font))) + pad * 2;
	/** The longest start of a cell, at a word boundary, that fits in the given height. */
	const fitting = (c: string, i: number, font: string, room: number): [string, string] => {
		if (heightOf(c, i, font) <= room) return [c, ''];
		const words = c.split(/(\s+)/);
		let lo = 0;
		let hi = words.length;
		while (lo < hi) {
			const mid = Math.ceil((lo + hi) / 2);
			if (heightOf(words.slice(0, mid).join(''), i, font) <= room) lo = mid;
			else hi = mid - 1;
		}
		if (lo === 0) lo = 1;
		return [words.slice(0, lo).join('').trimEnd(), words.slice(lo).join('').trimStart()];
	};
	const paint = (cells: string[], font: string, h: number, fill?: string, ink = st.text) => {
		let x = 50;
		const y = doc.y;
		cells.forEach((c, i) => {
			const w = widths[i]!;
			if (fill) doc.rect(x, y, w, h).fill(fill);
			doc.rect(x, y, w, h).lineWidth(0.5).strokeColor(st.tableBorder).stroke();
			doc
				.fillColor(ink)
				.font(fontFor(font, i))
				.fontSize(size)
				.text(c, x + pad, y + pad, { width: w - pad * 2, lineBreak: true });
			x += w;
		});
		doc.x = 50;
		doc.y = y + h;
	};
	const newPage = () => {
		doc.addPage();
		paint(header, 'bold', rowHeight(header, 'bold'), st.tableHeaderBg, st.tableHeaderText);
	};
	let stripe: string | undefined;
	const drawRow = (cells: string[]) => {
		let rest = cells;
		while (rest.some((c) => c)) {
			const h = rowHeight(rest, 'regular');
			if (doc.y + h <= bottom()) {
				paint(rest, 'regular', h, stripe);
				return;
			}
			const room = bottom() - doc.y - pad * 2;
			// A row that fits on a page of its own moves there whole; only a taller one is split.
			if (room < 40 || h <= bottom() - top - rowHeight(header, 'bold')) {
				newPage();
				continue;
			}
			const parts = rest.map((c, i) => fitting(c, i, 'regular', room));
			paint(
				parts.map((p) => p[0]),
				'regular',
				Math.max(...parts.map((p, i) => heightOf(p[0], i, 'regular'))) + pad * 2,
				stripe
			);
			rest = parts.map((p) => p[1]);
			newPage();
		}
	};
	if (doc.y + rowHeight(header, 'bold') + 30 > bottom()) doc.addPage();
	paint(header, 'bold', rowHeight(header, 'bold'), st.tableHeaderBg, st.tableHeaderText);
	rows.forEach((r, n) => {
		stripe = st.striped && n % 2 === 1 ? st.stripe : undefined;
		drawRow(r);
	});
}
