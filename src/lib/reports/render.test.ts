import { describe, expect, it } from 'vitest';
import { markdownToPdf } from './render';

/** Pages in a PDF: its page objects, not the page tree. */
const pages = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type \/Page\b(?!s)/g) ?? []).length;

describe('the PDF of a report (#232)', () => {
	it('has no empty pages after the last one with content', async () => {
		const one = await markdownToPdf('# Report\n\nOne short paragraph.', { title: 'Report' });
		expect(pages(one)).toBe(1);
		const long = await markdownToPdf(
			`# Report\n\n${'A paragraph that goes on. '.repeat(40)}\n\n`.repeat(12),
			{
				title: 'Report'
			}
		);
		const n = pages(long);
		expect(n).toBeGreaterThan(1);
		expect(n).toBeLessThan(6);
	});

	it('splits a table row taller than a page across pages instead of running off it', async () => {
		const cell = 'Evidence that is described at great length. '.repeat(400);
		const pdf = await markdownToPdf(
			`# Report\n\n| Finding details | |\n| --- | --- |\n| Evidence | ${cell} |\n| Priority | High |\n`,
			{ title: 'Report' }
		);
		expect(pages(pdf)).toBeGreaterThan(1);
		expect(pages(pdf)).toBeLessThan(8);
	});
});
