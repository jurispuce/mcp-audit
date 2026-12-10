/**
 * What the Conclusions list remembers when a requirement's page is opened from it (#212): the order of
 * the rows it showed, for previous and next on the page, and its filter, search and scroll, for Back.
 * Kept in the browser tab's session storage only.
 */
export const LIST_KEY = 'mcp-audit:requirement-list';

export interface ListMemory {
	order: string[];
	/** The list in words: "Needs action · No statement". */
	label: string;
	show: string;
	kinds: string[];
	query: string;
	scrollY: number;
}

export function readListMemory(): ListMemory | null {
	try {
		const m = JSON.parse(sessionStorage.getItem(LIST_KEY) ?? 'null') as ListMemory | null;
		return m && Array.isArray(m.order) ? m : null;
	} catch {
		return null;
	}
}
