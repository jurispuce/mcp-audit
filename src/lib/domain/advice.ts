/**
 * Advice in a finding's statement (#165, #236): the statement states the fact found; advice belongs in
 * the recommendation. Pure, so the fix panel can use it too.
 */
export const ADVICE = /\b(should|recommend|we suggest|ieteicams|vajadzētu|jā(?:ievieš|nodrošin))/i;

/** The word that makes a text advice, or null. */
export function adviceWord(text: string | null | undefined): string | null {
	return ADVICE.exec(text ?? '')?.[0] ?? null;
}

/** The sentences of a text, each with its trailing space trimmed. */
export function sentences(text: string): string[] {
	return text
		.split(/(?<=[.!?])\s+/)
		.map((s) => s.trim())
		.filter(Boolean);
}

/**
 * A first split of a statement that gives advice: the sentences without advice stay the statement, those
 * with advice go to the recommendation, after what it already says. The auditor checks and edits both.
 */
export function splitAdvice(
	statement: string,
	recommendation: string | null
): { statement: string; recommendation: string } {
	const all = sentences(statement);
	const fact = all.filter((s) => !ADVICE.test(s));
	const advice = all.filter((s) => ADVICE.test(s));
	return {
		statement: fact.join(' '),
		recommendation: [recommendation?.trim(), ...advice].filter(Boolean).join(' ')
	};
}
