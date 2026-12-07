import { describe, expect, it } from 'vitest';
import { versionLine } from './version';

describe('versionLine (#153)', () => {
	it('names the version, the build and the day, leaving out what is not set', () => {
		expect(versionLine('v1.2.4', '2b16846', '2026-12-07')).toBe('v1.2.4 · build 2b16846 · 2026-12-07');
		expect(versionLine('v1.2.4', '', '')).toBe('v1.2.4');
		expect(versionLine('dev', '', '2026-12-07')).toBe('dev · 2026-12-07');
	});

	it('does not repeat the commit when the version already names it', () => {
		expect(versionLine('2b16846', '2b16846', '2026-12-07')).toBe('2b16846 · 2026-12-07');
		expect(versionLine('v1.2.3-2-g2b16846', '2b16846', '')).toBe('v1.2.3-2-g2b16846');
	});
});
