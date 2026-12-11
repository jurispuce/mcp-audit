import { describe, expect, it } from 'vitest';
import { markdownToHtml } from './render';
import { reportParts } from './parts';

const md = `# Audit report

**Engagement:** Peak Defence 2026.Q4
**Classification:** Confidential, Peak Defence's own level
**Distribution:** The CISO

## 0. Document control

| Version | Date | Change |
| --- | --- | --- |
| 1.0 | 2026-12-11 | Draft |

## 1. Executive summary

The ISMS conforms with two minor non-conformities.

Of 134 requirements: 2 minor non-conformities.

## 2. Objective, scope and criteria

**Objective:** To support the management review.

## 8. Conclusion

It conforms; the auditee answers by January.

## Annex A. Evidence register

| ID | Title |
| --- | --- |
| DOC-01 | Policy |

## Annex B. Interviews

None.
`;

describe('the report part by part (#249)', () => {
	it('splits it as it prints, marks what the auditor wrote, and says where the rest comes from', () => {
		const parts = reportParts(markdownToHtml(md), {
			classification: "Confidential, Peak Defence's own level",
			distribution: 'The CISO',
			verdict: 'The ISMS conforms with two minor non-conformities.',
			objective: 'To support the management review.',
			conclusion: null
		});
		expect(parts.map((p) => [p.key, p.title])).toEqual([
			['cover', 'Cover'],
			['p0', '0. Document control'],
			['p1', '1. Executive summary'],
			['p2', '2. Objective, scope and criteria'],
			['p8', '8. Conclusion'],
			['annexes', 'Annexes']
		]);
		const [cover, p0, p1, , p8, annexes] = parts;
		expect(cover!.written).toEqual(['classification', 'distribution']);
		expect(cover!.html).toContain(
			'<mark class="au-rt-mine">Confidential, Peak Defence&#39;s own level</mark>'
		);
		expect(cover!.html).toContain('<mark class="au-rt-mine">The CISO</mark>');
		expect(p1!.html).toContain(
			'<mark class="au-rt-mine">The ISMS conforms with two minor non-conformities.</mark>'
		);
		// The counts are built, so not marked.
		expect(p1!.html).not.toContain('<mark class="au-rt-mine">Of 134');
		expect(p1!.built.map((b) => b.href)).toContain('/findings/limitations');
		expect(p0!.written).toEqual([]);
		// Nothing written: nothing marked.
		expect(p8!.html).not.toContain('<mark');
		expect(annexes!.html).toContain('Annex A. Evidence register');
		expect(annexes!.html).toContain('Annex B. Interviews');
	});
});
