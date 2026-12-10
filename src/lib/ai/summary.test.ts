import { describe, expect, it } from 'vitest';
import { inlineParts, plainSummary, summaryBlocks } from './summary';

describe('an AI run summary as the auditor reads it (#220)', () => {
	it('shows bold, code and lists as such, and the rest as text', () => {
		const text = [
			'Units 1 to 1: **A.5.21 (F-62):** I proposed `cn` at low confidence.',
			'',
			'- **What changed:** I read DOC-22.',
			'  - SYS-16 is a description.',
			'- **What to check:** link them.',
			'',
			'### Next',
			'Close EV-64.'
		].join('\n');
		expect(summaryBlocks(text)).toEqual([
			{
				kind: 'p',
				lines: [
					[
						{ text: 'Units 1 to 1: ' },
						{ text: 'A.5.21 (F-62):', bold: true },
						{ text: ' I proposed ' },
						{ text: 'cn', code: true },
						{ text: ' at low confidence.' }
					]
				]
			},
			{
				kind: 'ul',
				items: [
					{ depth: 0, parts: [{ text: 'What changed:', bold: true }, { text: ' I read DOC-22.' }] },
					{ depth: 1, parts: [{ text: 'SYS-16 is a description.' }] },
					{ depth: 0, parts: [{ text: 'What to check:', bold: true }, { text: ' link them.' }] }
				]
			},
			{ kind: 'p', lines: [[{ text: 'Next', bold: true }], [{ text: 'Close EV-64.' }]] }
		]);
	});

	it('keeps markup in a summary as text, and gives a plain line for previews', () => {
		expect(inlineParts('<img src=x onerror=alert(1)> **ok**')).toEqual([
			{ text: '<img src=x onerror=alert(1)> ' },
			{ text: 'ok', bold: true }
		]);
		expect(plainSummary('**A.5.21:** proposed `cn`.\n- one\n- two')).toBe('A.5.21: proposed cn. · one · two');
	});
});
