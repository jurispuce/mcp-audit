/**
 * The findings report part by part (#249): the cover, parts 0 to 8 and the annexes, each as it will
 * print, with the fields the auditor writes in it and where its other content comes from. Pure: the
 * Report tab and its tests use it.
 */
export type WrittenField =
	| 'classification'
	| 'distribution'
	| 'verdict'
	| 'objective'
	| 'exclusions'
	| 'method'
	| 'independence'
	| 'conclusion';

export interface ReportPart {
	/** cover, p0 … p8, annexes: also the anchor. */
	key: string;
	title: string;
	/** The part as it will print, with the auditor's own text marked. */
	html: string;
	written: WrittenField[];
	/** Where the rest comes from: a label and a path under /e/:e. */
	built: { label: string; href: string }[];
}

const WRITTEN: Record<string, WrittenField[]> = {
	cover: ['classification', 'distribution'],
	p1: ['verdict'],
	p2: ['objective', 'exclusions'],
	p3: ['method', 'independence'],
	p8: ['conclusion']
};

const BUILT: Record<string, { label: string; href: string }[]> = {
	cover: [
		{ label: 'Engagement, auditee and dates: Home, engagement details', href: '' },
		{ label: 'Authors: Set-up, Audit team', href: '/setup/team' },
		{ label: 'Report version and date: Versions, above', href: '/findings/report#versions' }
	],
	p0: [{ label: 'The versions issued: Versions, above', href: '/findings/report#versions' }],
	p1: [
		{ label: 'The counts: the conclusions', href: '/findings/conclusions' },
		{
			label: "Top findings and priority actions: each finding's statement, recommendation and priority",
			href: '/findings/conclusions'
		},
		{ label: 'Limitations line: Limitations', href: '/findings/limitations' }
	],
	p2: [
		{ label: 'Scopes: Set-up, Scopes', href: '/setup/scopes' },
		{ label: 'Criteria and requirements: Set-up, Requirements', href: '/setup/requirements' },
		{ label: "The auditee's documents: Set-up, Documents", href: '/setup/documents' }
	],
	p3: [
		{ label: 'Events, dates, on site or remote: Run, events', href: '/run/events' },
		{ label: 'Team: Set-up, Audit team', href: '/setup/team' },
		{ label: 'Grading scale: Home, finding scale', href: '' }
	],
	p4: [{ label: 'Limitations', href: '/findings/limitations' }],
	p5: [{ label: 'Results: Conclusions, Requirements to report', href: '/findings/conclusions' }],
	p6: [{ label: 'Each finding, on its requirement page from Conclusions', href: '/findings/conclusions' }],
	p7: [{ label: "The non-conformities and the auditee's answers: Action plan", href: '/findings/responses' }],
	annexes: [
		{ label: 'Evidence and requests: Run, Evidence', href: '/run/evidence' },
		{ label: 'Interviews and observations: Run, events', href: '/run/events' },
		{ label: 'Sign-off: Set-up, Audit team', href: '/setup/team' }
	]
};

const esc = (s: string) =>
	s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const textOf = (html: string) =>
	html
		.replace(/<[^>]+>/g, '')
		.replace(/&amp;/g, '&')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.trim();

/** Mark the auditor's own words in a part: the first line of each written field, where it prints. */
function markWritten(html: string, values: string[]): string {
	let out = html;
	for (const v of values) {
		const line = v
			.split(/\r?\n/)
			.find((l) => l.trim())
			?.trim();
		if (!line || line.length < 3) continue;
		const needle = esc(line);
		const i = out.indexOf(needle);
		if (i >= 0)
			out = `${out.slice(0, i)}<mark class="au-rt-mine">${needle}</mark>${out.slice(i + needle.length)}`;
	}
	return out;
}

/** Split the report's HTML into its parts, in report order; the annexes together as one. */
export function reportParts(html: string, basis: Partial<Record<WrittenField, string | null>>): ReportPart[] {
	const pieces = html.split(/(?=<h2[ >])/);
	const parts: ReportPart[] = [];
	const add = (key: string, title: string, body: string) => {
		const written = WRITTEN[key] ?? [];
		const values = written.map((f) => basis[f]).filter((v): v is string => !!v);
		parts.push({ key, title, html: markWritten(body, values), written, built: BUILT[key] ?? [] });
	};
	// The cover lines (**Engagement:** …) break one per line, as the report prints them.
	add('cover', 'Cover', (pieces[0] ?? '').replace(/\n(?=<strong>)/g, '<br>\n'));
	let annexes = '';
	for (const piece of pieces.slice(1)) {
		const title = textOf(piece.match(/<h2[^>]*>([^]*?)<\/h2>/)?.[1] ?? '');
		const n = title.match(/^(\d+)\./)?.[1];
		if (n !== undefined && !annexes) add(`p${n}`, title, piece);
		else annexes += piece;
	}
	if (annexes) add('annexes', 'Annexes', annexes);
	return parts;
}

/** What each written field is, for the Report tab (#249). */
export const FIELD_INFO: Record<WrittenField, { label: string; hint: string; rows: number }> = {
	classification: {
		label: 'Classification',
		hint: 'For example Confidential, or the auditee’s own level.',
		rows: 2
	},
	distribution: { label: 'Distribution', hint: 'Who may receive the report, by role.', rows: 3 },
	verdict: {
		label: 'Verdict',
		hint: 'Page one: the overall verdict in one sentence, for management.',
		rows: 3
	},
	objective: { label: 'Objective', hint: 'Why the audit is done, and which decision it supports.', rows: 3 },
	exclusions: {
		label: 'Exclusions',
		hint: 'Sites, services, processes or suppliers left out, and why; “None” if nothing.',
		rows: 3
	},
	method: {
		label: 'Method and sampling',
		hint: 'Document review, interviews, observation, tests; what was sampled and how.',
		rows: 5
	},
	independence: {
		label: 'Independence',
		hint: 'That nobody audited their own work, and the team’s competence.',
		rows: 3
	},
	conclusion: {
		label: 'Conclusion and next steps',
		hint: 'The conformity opinion, and what happens next (the auditee’s action plan, follow-up).',
		rows: 4
	}
};
