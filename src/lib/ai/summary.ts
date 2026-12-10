/**
 * An AI run's summary, as the auditor reads it (#220). Models write light markdown (bold, code, lists,
 * headings) even when asked for plain text. This reads that much of it into blocks the screen renders as
 * text: nothing in a summary is ever inserted as HTML.
 */
export interface Inline {
	text: string;
	bold?: boolean;
	code?: boolean;
}
export type SummaryBlock =
	{ kind: 'p'; lines: Inline[][] } | { kind: 'ul'; items: { depth: number; parts: Inline[] }[] };

const LIST = /^(\s*)(?:[-*•]|\d+[.)])\s+(.*)$/;
const HEADING = /^\s*#{1,6}\s+(.*)$/;

/** Bold (**…**, __…__) and code (`…`) within one line; the rest is text. */
export function inlineParts(line: string): Inline[] {
	const out: Inline[] = [];
	for (const piece of line.split(/(\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`)/)) {
		if (!piece) continue;
		if (/^(\*\*|__).+\1$/.test(piece)) out.push({ text: piece.slice(2, -2), bold: true });
		else if (/^`.+`$/.test(piece)) out.push({ text: piece.slice(1, -1), code: true });
		else out.push({ text: piece });
	}
	return out;
}

export function summaryBlocks(text: string): SummaryBlock[] {
	const blocks: SummaryBlock[] = [];
	for (const chunk of text.replace(/\r\n/g, '\n').split(/\n\s*\n/)) {
		let para: Inline[][] = [];
		let list: { depth: number; parts: Inline[] }[] = [];
		const flush = () => {
			if (para.length) blocks.push({ kind: 'p', lines: para });
			if (list.length) blocks.push({ kind: 'ul', items: list });
			para = [];
			list = [];
		};
		for (const raw of chunk.split('\n')) {
			if (!raw.trim()) continue;
			const item = raw.match(LIST);
			if (item) {
				if (para.length) flush();
				list.push({ depth: item[1]!.replace(/\t/g, '  ').length >= 2 ? 1 : 0, parts: inlineParts(item[2]!) });
				continue;
			}
			if (list.length) flush();
			const heading = raw.match(HEADING);
			para.push(
				heading ? [{ text: heading[1]!.replace(/[*_`]/g, ''), bold: true }] : inlineParts(raw.trim())
			);
		}
		flush();
	}
	return blocks;
}

/** The summary as one plain line of text, for previews. */
export function plainSummary(text: string): string {
	return text
		.replace(/\*\*([^*\n]+)\*\*|__([^_\n]+)__|`([^`\n]+)`/g, (_m, a, b, c) => a ?? b ?? c)
		.replace(/^\s*#{1,6}\s+/gm, '')
		.replace(/^\s*[-*•]\s+/gm, '· ')
		.replace(/\s*\n\s*/g, ' ')
		.trim();
}
