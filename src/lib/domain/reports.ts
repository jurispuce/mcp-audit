import type { AppDatabase } from '#lib/db/client.ts';
import { eventWords, findingsWords } from '#lib/reports/i18n.ts';
import { markdownToDocx, markdownToPdf } from '#lib/reports/render.ts';
import { readReportStyle } from './report-style';
import { fillTemplate, readTemplate } from '#lib/reports/template.ts';
import { findingsReportHtml } from '#lib/reports/html.ts';
import type { ReportStyle } from '#lib/reports/style.ts';
import { listArtifacts, registerGeneratedArtifact, type Artifact } from './artifacts';
import { findingScaleOf, getEngagement, listMembers, listScopes } from './engagements';
import { ValidationError } from './errors';
import { listLimitations } from './limitations';
import { getRequirement, listSources } from './library';
import { makeSpreadsheet } from '#lib/reports/xlsx.ts';
import { listLinks, listNotes } from './execution';
import { gapsOf, unitCards, type FindingGap } from './findings';
import { evidenceLabel, getEvent, listEvents, listEvidence, testsLine } from './planning';
import { listSelected } from './selection';
import { listUsers } from './users';
import type { Actor } from './write';

/**
 * The post-event report (shared with attendees) and the findings report (the audit report), filled
 * from the skills' templates in the report language. Neither holds suspected issues, sufficiency
 * judgements or criticality; the findings report holds approved findings only unless a draft is asked
 * for, and then it says DRAFT.
 */

export type ReportFormat = 'docx' | 'pdf';
/** The findings report also exports as one self-contained HTML file (#238). */
export type FindingsFormat = ReportFormat | 'html';
const MIME: Record<ReportFormat, string> = {
	docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
	pdf: 'application/pdf'
};
const esc = (s: string) => s.replace(/[\\`*_[\]<>|#]/g, (c) => `\\${c}`);

export interface ReportDocument {
	markdown: string;
	language: string;
	translated: boolean;
}

async function store(
	app: AppDatabase,
	actor: Actor,
	filesDir: string,
	engagementId: string,
	doc: ReportDocument,
	format: ReportFormat,
	base: string,
	today: Date
): Promise<Artifact> {
	const title = doc.markdown.split('\n')[0]!.replace(/^#\s*/, '').replace(/\\/g, '');
	const bytes =
		format === 'docx'
			? await markdownToDocx(doc.markdown, { title, language: doc.language, style: readReportStyle(app) })
			: await markdownToPdf(doc.markdown, { title, language: doc.language, style: readReportStyle(app) });
	const date = today.toISOString().slice(0, 10);
	return registerGeneratedArtifact(app, actor, filesDir, engagementId, {
		title: `${title} (${date})`,
		filename: `${base}-${date}.${format}`,
		mimeType: MIME[format],
		bytes: new Uint8Array(bytes),
		text: doc.markdown,
		language: doc.language
	});
}

function auditors(app: AppDatabase, engagementId: string) {
	const members = listMembers(app, engagementId);
	const lead = members.find((m) => m.role === 'lead_auditor');
	const email = lead ? listUsers(app).find((u) => u.id === lead.userId)?.email : undefined;
	return {
		names: members.map((m) => m.name).join(', '),
		contact: lead ? `${lead.name}${email ? ` <${email}>` : ''}` : ''
	};
}

// ---- Post-event report

export function buildPostEventReport(
	app: AppDatabase,
	engagementId: string,
	eventId: string
): ReportDocument {
	const e = getEngagement(app, engagementId);
	const ev = getEvent(app, engagementId, eventId);
	const { words, lines, translated } = eventWords(e.reportLanguage);
	const evidence = listEvidence(app, engagementId, { eventId }).filter((x) => !x.proposed);
	// What was shown, by name: the documents and screenshots (#124) confirmed for each item.
	const shown = new Map<string, string[]>();
	for (const l of listLinks(app, engagementId, { eventId }).filter((l) => l.status === 'confirmed'))
		shown.set(l.evidenceItemId, [...(shown.get(l.evidenceItemId) ?? []), l.artifactTitle]);
	const who = auditors(app, engagementId);
	const providers = ev.participants.map((p) => p.label).join(', ') || ev.participantsNote || '';
	const next = listEvents(app, engagementId).find(
		(x) =>
			!x.proposed &&
			x.id !== ev.id &&
			x.date &&
			(!ev.date || x.date > ev.date) &&
			x.participantIds.some((p) => ev.participantIds.includes(p))
	);
	// A withdrawn promise (#127) is not a follow-up.
	const promiseNotes = listNotes(app, engagementId, { eventId, type: 'promise' }).filter(
		(n) => n.resolution !== 'withdrawn' && !n.mentions.some((m) => m.type === 'evidence_item')
	);
	const promised = evidence.filter((x) => x.status === 'promised');
	const markdown = fillTemplate(readTemplate('audit-event-debrief', 'post-event-report-template.md'), {
		translations: lines,
		values: {
			'engagement name': e.name,
			'event title': ev.title,
			format: words.formats[ev.format] ?? ev.formatLabel,
			date: ev.date ?? words.noDate,
			time: ev.startTime ?? '',
			'roles, names if recorded': [ev.participantsLine].filter(Boolean).join(''),
			auditors: who.names
		},
		blocks: {
			'Topics covered': ev.requirements.length
				? ev.requirements.map((r) => `- ${esc(r.refCode)} ${esc(r.title)}`).join('\n')
				: esc(words.nothing),
			'Next steps': esc(
				next
					? words.nextEvent(next.title, [next.date, next.startTime].filter(Boolean).join(' '))
					: words.sendTo(who.contact || '—')
			)
		},
		rows: {
			'Received during the event': evidence
				.filter((x) => x.status === 'received')
				.map((x) => ({
					'evidence item': evidenceLabel(x),
					role: providers,
					'document / record / screen shown / explanation':
						shown.get(x.id)?.join(', ') || (words.form[x.kind] ?? x.kind)
				})),
			'Still outstanding': evidence
				.filter((x) => ['planned', 'missing', 'partial'].includes(x.status))
				.map((x) => ({
					'evidence item': evidenceLabel(x),
					'requirement reference': [x.requirementRefs.join(', '), testsLine(x)].filter(Boolean).join('; '),
					'not yet provided / partly provided':
						x.status === 'partial'
							? words.partlyProvided
							: x.status === 'missing'
								? words.willNotBeProvided(x.closedReason ?? '')
								: words.notProvided
				})),
			'Agreed follow-ups': [
				...promised.map((x) => ({
					promise: evidenceLabel(x),
					role: x.promisedBy ?? '',
					'date or "no date agreed"': x.promisedDue ?? words.noDateAgreed
				})),
				...promiseNotes.map((n) => ({
					promise: n.text,
					role: n.mentions
						.filter((m) => m.type === 'person')
						.map((m) => m.label)
						.join(', '),
					'date or "no date agreed"': /\b(\d{4}-\d{2}-\d{2})\b/.exec(n.text)?.[1] ?? words.noDateAgreed
				}))
			]
		}
	});
	return { markdown, language: e.reportLanguage, translated };
}

export async function exportPostEventReport(
	app: AppDatabase,
	actor: Actor,
	filesDir: string,
	engagementId: string,
	eventId: string,
	format: ReportFormat,
	today = new Date()
) {
	return store(
		app,
		actor,
		filesDir,
		engagementId,
		buildPostEventReport(app, engagementId, eventId),
		format,
		`post-event-report`,
		today
	);
}

// ---- Findings report

export interface FindingsReport extends ReportDocument {
	approved: number;
	drafts: number;
	units: number;
	draft: boolean;
	/** The results matrix for the spreadsheet annex, when it has more than MATRIX_ROWS rows (#165). */
	matrix: { file: string; rows: string[][] } | null;
	/** The non-conformities as the corrective action plan describes them (#165). */
	cap: { finding: string; grade: string; requirement: string; statement: string; evidence: string }[];
	/** What the HTML report's overview shows and filters (#238), in the report language. */
	overview: ReportOverview;
}

/** One requirement on the HTML report's overview (#238). */
export interface OverviewRow {
	/** R-01, the row of part 5. */
	id: string;
	requirement: string;
	source: string;
	/** The printed result: a grade, Not verified, Excluded or Not concluded. */
	result: string;
	tone: 'neutral' | 'ok' | 'info' | 'warn' | 'danger';
	/** F-07, when the result has a finding in part 6. */
	finding: string;
	priority: string;
}
export interface ReportOverview {
	verdict: string;
	/** Results in the order page one counts them. */
	results: { result: string; tone: OverviewRow['tone']; n: number }[];
	rows: OverviewRow[];
}

export function buildFindingsReport(
	app: AppDatabase,
	engagementId: string,
	options: FindingsReportOptions = {},
	today = new Date()
): FindingsReport {
	const e = getEngagement(app, engagementId);
	const { words, lines, translated } = findingsWords(e.reportLanguage);
	const basis = e.reportBasis;
	const cards = unitCards(app, engagementId);
	/** Excluded from the audit scope (#201): printed as Excluded, outside the conformity opinion. */
	const isExcluded = (c: (typeof cards)[number]) => !!c.excludedReason;
	const isIncluded = (c: (typeof cards)[number]) =>
		!isExcluded(c) &&
		!!c.finding?.value &&
		(c.finding.status === 'approved' || (!!options.includeDrafts && c.finding.status === 'draft'));
	const included = cards.filter(isIncluded);
	const draftCount = cards.filter((c) => c.finding?.status === 'draft').length;
	const isDraft = !!options.includeDrafts && included.some((c) => c.finding!.status !== 'approved');
	const mark = (c: (typeof cards)[number]) => (c.finding!.status === 'approved' ? '' : words.draftMark);
	const scale = findingScaleOf(app, engagementId, { all: true });
	const scopes = listScopes(app, engagementId);
	const multi = e.scopeMode === 'multiple' && scopes.length > 1;
	const scopeOf = (c: (typeof cards)[number]) =>
		c.scopeId ? c.scopeName : multi ? scopes.map((s) => s.name).join(', ') : c.scopeName;
	const CONFORM = new Set(['c', 'cp', 'cn']);
	/** The grade a value prints as (#165): every conformity as Conforms, Not verified as such. */
	const grade = (code: string, label: string) =>
		CONFORM.has(code) ? words.conforms : code === 'na' ? words.notVerified : label;
	const markOf = (v: { code: string; mark: string | null }) => v.mark ?? v.code.toUpperCase();
	const accepted = listLimitations(app, engagementId).filter((l) => !l.proposed);
	// A limitation is never excluded itself (#201): every accepted one is in part 4.
	const limitations = accepted;
	const limitById = new Map(accepted.map((l) => [l.id, l]));
	const excludedCards = cards.filter(isExcluded);
	const gradeOf = (c: (typeof cards)[number]) => grade(c.finding!.value!.code, c.finding!.value!.label);

	// The evidence register (#163): the IDs of what each card's evidence rests on.
	const events = listEvents(app, engagementId).filter((x) => !x.proposed);
	const eventCode = new Map(events.map((x) => [x.id, x.registerCode]));
	const itemEvent = new Map(listEvidence(app, engagementId).map((x) => [x.id, x.eventId]));
	const evidenceOf = (c: (typeof cards)[number], onlyCited = true) => {
		const cited = c.finding?.evidenceItemIds ?? [];
		const items = c.evidence.filter(
			(x) =>
				(x.status === 'received' || x.status === 'partial') &&
				(!onlyCited || !cited.length || cited.includes(x.id))
		);
		const ids = new Set<string>();
		for (const x of items) {
			for (const l of x.links) if (l.status === 'confirmed' && l.artifactCode) ids.add(l.artifactCode);
			const ev = eventCode.get(itemEvent.get(x.id) ?? '');
			if (ev) ids.add(ev);
		}
		return { ids: [...ids].sort(), items };
	};
	const shown = (c: (typeof cards)[number]) =>
		evidenceOf(c)
			.items.map(
				(x) =>
					`${x.text}${x.links
						.filter((l) => l.status === 'confirmed')
						.map(
							(l) =>
								` (${[l.artifactCode, l.artifactTitle].filter(Boolean).join(' ')}${l.locator ? `, ${l.locator}` : ''})`
						)
						.join('')}`
			)
			.join('; ') || words.none;

	// Requirement rows R-01, R-02, … in selection order (#165), each with its finding's F code.
	const rowId = new Map(cards.map((c, i) => [c.unitId, `R-${String(i + 1).padStart(2, '0')}`]));
	const statusOf = (c: (typeof cards)[number]) =>
		isExcluded(c)
			? words.excluded
			: isIncluded(c)
				? `${markOf(c.finding!.value!)} ${gradeOf(c)}${mark(c)}`
				: words.notConcluded;
	const findingRef = (c: (typeof cards)[number]) => {
		if (!isIncluded(c)) return '';
		const v = c.finding!.value!;
		if (v.code === 'na')
			return (
				c
					.finding!.limitationIds.map((id) => limitById.get(id)?.refCode)
					.filter(Boolean)
					.join(', ') || words.none
			);
		return CONFORM.has(v.code) && v.code === 'c' ? '' : (c.finding!.refCode ?? '');
	};

	// The numbers on page one: requirements per printed grade, in scale order, then not concluded.
	const counts = new Map<string, number>();
	for (const v of scale) {
		const g = grade(v.code, v.label);
		if (!counts.has(g)) counts.set(g, 0);
	}
	for (const c of cards) {
		const g = isExcluded(c) ? words.excluded : isIncluded(c) ? gradeOf(c) : words.notConcluded;
		counts.set(g, (counts.get(g) ?? 0) + 1);
	}
	const numbers = words.numbers(
		cards.length,
		[...counts].filter(([, n]) => n > 0).map(([g, n]) => words.part(n, g))
	);

	const severity = (c: (typeof cards)[number]) =>
		scale.find((v) => v.id === c.finding!.value!.id)?.position ?? 0;
	const PRIO: Record<string, number> = { high: 0, medium: 1, low: 2 };
	const nc = included
		.filter((c) => c.finding!.value!.isNonconformity)
		.sort((a, b) => severity(b) - severity(a));
	const improve = included
		.filter((c) => ['obs', 'ofi'].includes(c.finding!.value!.code))
		.sort((a, b) => severity(b) - severity(a));
	const register = included
		.filter((c) => !['c', 'na'].includes(c.finding!.value!.code))
		.sort((a, b) => severity(b) - severity(a));
	const strengths = included.filter((c) => c.finding!.value!.code === 'cp');
	const head = (c: (typeof cards)[number]) =>
		`${c.finding!.refCode ?? ''} · ${markOf(c.finding!.value!)} · ${c.refCode} ${c.title}${multi ? `, ${scopeOf(c)}` : ''}`;
	const fact = (c: (typeof cards)[number]) => c.finding!.statement || c.finding!.rationale || '';
	const bullet = (s: string) => `- ${esc(s)}`;
	/** A Markdown table (#232): every cell escaped and on one line. */
	const table = (head: string[], body: string[][]) =>
		[
			`| ${head.map(esc).join(' | ')} |`,
			`| ${head.map(() => '---').join(' | ')} |`,
			...body.map((r) => `| ${r.map((c) => esc(c.replace(/\r?\n/g, ' ').trim()) || ' ').join(' | ')} |`)
		].join('\n');
	const col = words.columns;
	// Each criteria document's edition (#259), for part 2 and each finding's Requirement row.
	const editionOf = new Map(listSources(app).map((x) => [x.code, x.edition]));
	const sourceTitleOf = new Map(listSelected(app, engagementId).map((x) => [x.requirementId, x.sourceTitle]));
	/**
	 * What a finding was made against (#259): the clause and its title, the criteria document with its edition
	 * and where in it, then what it asks.
	 */
	const requirementLine = (c: (typeof cards)[number]) => {
		const title = sourceTitleOf.get(c.requirementId) ?? c.sourceCode;
		const edition = editionOf.get(c.sourceCode);
		const doc = `${title}${edition && !title.includes(edition) ? `, ${edition}` : ''} (${c.sourceCode})`;
		const at = getRequirement(app, c.requirementId).locator;
		const asks = c.text && c.text !== c.title ? `: ${c.text}` : '';
		return `${c.refCode} ${c.title}, ${doc}${at ? `, ${at}` : ''}${asks}`;
	};

	const top = [...nc, ...improve.filter((c) => c.finding!.value!.code === 'obs')].slice(0, 5);
	const actions = [...nc, ...improve]
		.filter((c) => c.finding!.priority)
		.sort((a, b) => PRIO[a.finding!.priority!]! - PRIO[b.finding!.priority!]! || severity(b) - severity(a));
	const summary = [
		esc(basis.verdict || words.verdictMissing),
		esc(numbers),
		...(top.length
			? [
					`**${words.topFindings}**`,
					table(
						[col.finding, col.grade, col.requirement, col.found],
						top.map((c) => [
							c.finding!.refCode ?? '',
							`${markOf(c.finding!.value!)} ${c.finding!.value!.label}`,
							`${c.refCode} ${c.title}${multi ? `, ${scopeOf(c)}` : ''}`,
							fact(c)
						])
					)
				]
			: []),
		...(actions.length
			? [
					`**${words.priorityActions}**`,
					actions
						.map(
							(c, i) =>
								`${i + 1}. ${esc(`${words.priority[c.finding!.priority!]}: ${c.finding!.refCode ?? ''} ${c.finding!.recommendation || fact(c)}`)}`
						)
						.join('\n')
				]
			: []),
		...(strengths.length
			? [
					`**${words.strengths}**`,
					strengths.map((c) => bullet(`${c.refCode} ${c.title}: ${fact(c)}`)).join('\n')
				]
			: []),
		esc(
			words.limitationsLine(limitations.length ? limitations.map((l) => l.refCode).join(', ') : words.none)
		),
		esc(words.distributionLine(basis.distribution || words.notStated))
	].join('\n\n');

	// Part 2: objective, scopes, exclusions, criteria, the auditee's own documents.
	const selected = listSelected(app, engagementId);
	const bySource = new Map<string, { title: string; refs: string[] }>();
	for (const s of selected) {
		const k = s.sourceCode;
		bySource.set(k, { title: s.sourceTitle, refs: [...(bySource.get(k)?.refs ?? []), s.refCode] });
	}
	const artifacts = listArtifacts(app, engagementId).filter((a) => a.kind !== 'generated_report');
	const RULES = new Set(['policy', 'procedure', 'instruction', 'statement_of_applicability']);
	const ruleDocs = artifacts.filter((a) => a.state === 'received' && a.kind && RULES.has(a.kind));
	const part2 = [
		`**${words.objective}:** ${esc(basis.objective || words.notStated)}`,
		`**${words.scopes}:** ${esc(scopes.map((s) => s.name).join(', '))}`,
		`**${words.exclusions}:** ${esc(basis.exclusions || (excludedCards.length ? '' : words.notStated))}`.trim(),
		...(excludedCards.length
			? [
					esc(words.excludedIntro),
					table(
						[col.requirement, col.reason],
						excludedCards.map((c) => [
							`${c.refCode} ${c.title}${multi ? `, ${scopeOf(c)}` : ''}`,
							c.excludedReason ?? ''
						])
					)
				]
			: []),
		`**${words.criteria}:**`,
		table(
			[col.source, col.version, col.selected],
			[...bySource].map(([code, x]) => [
				`${x.title} (${code})`,
				editionOf.get(code) || '—',
				x.refs.join(', ')
			])
		),
		`**${words.internalDocuments}:**`,
		ruleDocs.length
			? table(
					['ID', col.document, col.version, col.date],
					ruleDocs.map((a) => [
						a.registerCode ?? '',
						a.displayName,
						a.versionLabel ?? '',
						a.approvalDate ?? ''
					])
				)
			: esc(words.none)
	].join('\n\n');

	// Part 3: when and where, the team and its independence, methods and sampling. The Post-audit review
	// (#206) is no event of the fieldwork; the late documents the auditor chose to name are listed instead.
	const held = events.filter((x) => x.status === 'held' && !x.postAudit);
	const late = artifacts
		.filter((a) => a.reportLate && a.state === 'received')
		.map(
			(a) =>
				`${[a.registerCode, a.displayName].filter(Boolean).join(' ')}${a.receivedAt ? ` (${words.receivedOn(a.receivedAt.toISOString().slice(0, 10))})` : ''}`
		);
	const byFormat = new Map<string, number>();
	for (const x of held) byFormat.set(x.formatLabel, (byFormat.get(x.formatLabel) ?? 0) + 1);
	const members = listMembers(app, engagementId);
	const part3 = [
		`**${words.gathered}:**`,
		held.length
			? table(
					[col.date, 'ID', col.event, col.kind, col.where],
					held.map((x) => [
						x.date ?? '',
						x.registerCode ?? '',
						x.title,
						x.formatLabel,
						x.location || words.remote
					])
				)
			: esc(words.none),
		`**${words.team}:** ${esc(members.map((m) => `${m.name} (${words.signOffRoles[m.role] ?? m.role})`).join(', '))}`,
		`**${words.independence}:** ${esc(basis.independence || words.notStated)}`,
		`**${words.method}:** ${[
			basis.method ? esc(basis.method) : '',
			esc(
				words.methodCounts(
					[...byFormat].map(([f, n]) => `${f} ${n}`).join(', '),
					artifacts.filter((a) => a.state === 'received').length
				)
			),
			late.length ? esc(words.lateEvidence(late.join('; '))) : ''
		]
			.filter(Boolean)
			.join(' ')}`
	].join('\n\n');

	// Part 5: the matrix, or above 100 rows totals by area with the matrix as a spreadsheet annex.
	const inAnnex = cards.length > (options.matrixLimit ?? MATRIX_ROWS);
	const areaOf = (c: (typeof cards)[number]) => `${c.sourceCode} ${c.refCode.split(/[.(]/)[0]}`;
	const areas = new Map<string, Map<string, number>>();
	for (const c of cards) {
		const a = areas.get(areaOf(c)) ?? new Map<string, number>();
		const g = isExcluded(c) ? words.excluded : isIncluded(c) ? gradeOf(c) : words.notConcluded;
		a.set(g, (a.get(g) ?? 0) + 1);
		areas.set(areaOf(c), a);
	}
	const gradesUsed = [...counts].filter(([, n]) => n > 0).map(([g]) => g);
	const totals = [
		`| ${words.areaHeader} | ${gradesUsed.map(esc).join(' | ')} |`,
		`| --- | ${gradesUsed.map(() => '---').join(' | ')} |`,
		...[...areas].map(
			([a, m]) => `| ${esc(a)} | ${gradesUsed.map((g) => String(m.get(g) ?? 0)).join(' | ')} |`
		)
	].join('\n');
	const annexFile = options.matrixFile ?? 'results-matrix.xlsx';
	const matrixRows = cards.map((c) => ({
		'requirement id': rowId.get(c.unitId)!,
		requirement: `${c.title}${multi ? `, ${scopeOf(c)}` : ''}`,
		source: `${c.sourceCode} ${c.refCode}`,
		'evidence ids': evidenceOf(c, false).ids.join(', ') || words.none,
		status: statusOf(c),
		'finding id': findingRef(c)
	}));

	// Part 7: every non-conformity as ISO 19011 describes it, with the auditee's answers or blanks.
	const responses = options.responses ?? new Map<string, CapResponse>();
	const capInfo = improve.length
		? `\n\n${esc(words.forInformation)}\n\n${improve.map((c) => bullet(`${head(c)}: ${fact(c)}`)).join('\n')}`
		: '';

	const markdown = fillTemplate(readTemplate('audit-assurance-review', 'findings-report-template.md'), {
		translations: lines,
		values: {
			'(DRAFT) if not all findings are approved': isDraft ? words.draft : '',
			'engagement name': e.name,
			auditee: e.auditeeName,
			'start date': e.startDate,
			'end date': e.endDate ?? words.noEndDate,
			'report version': options.version ?? '1.0',
			date: today.toISOString().slice(0, 10),
			auditors: auditors(app, engagementId).names,
			classification: basis.classification || words.notStated,
			distribution: basis.distribution || words.notStated
		},
		blocks: {
			'1. Executive summary': summary,
			'2. Objective, scope and criteria': part2,
			'3. Method, team and evidence base': part3,
			'4. Limitations': esc(limitations.length ? words.limitationsIntro : words.none),
			'5. Results per requirement': inAnnex
				? `${esc(words.matrixInAnnex(annexFile))}\n\n${totals}`
				: esc(words.matrixIntro),
			'7. Corrective action plan': `${esc(nc.length ? words.capIntro : words.none)}${capInfo}`,
			'8. Conclusion': esc(basis.conclusion || words.conclusionMissing)
		},
		rows: {
			'0. Document control': (
				options.changes ?? [
					{ version: '1.0', date: today.toISOString().slice(0, 10), change: words.firstVersion }
				]
			).map((x) => ({ version: x.version, 'change date': x.date, change: x.change })),
			'3. Method, team and evidence base': scale
				.filter((v) => v.active)
				.map((v) => ({ mark: markOf(v), grade: v.label, meaning: v.meaning ?? '' })),
			'4. Limitations': limitations.map((l) => ({
				'limitation id': l.refCode,
				'what could not be verified': l.text,
				why: l.reason ?? ''
			})),
			'5. Results per requirement': inAnnex ? [] : matrixRows,
			'Annex A. Evidence register': [
				...artifacts
					.filter((a) => a.registerCode)
					.map((a) => ({
						'evidence id': a.registerCode!,
						'evidence title': a.displayName,
						'evidence version': a.versionLabel ?? '',
						'evidence date': a.approvalDate ?? (a.receivedAt ? a.receivedAt.toISOString().slice(0, 10) : ''),
						'evidence source': a.receivedFrom ?? ''
					})),
				...events
					.filter((x) => x.registerCode && x.status === 'held')
					.map((x) => ({
						'evidence id': x.registerCode!,
						'evidence title': `${x.formatLabel}: ${x.title}`,
						'evidence version': '',
						'evidence date': x.date ?? '',
						'evidence source': x.participantsLine
					}))
			].sort((a, b) => a['evidence id'].localeCompare(b['evidence id'])),
			'Annex B. Interviews': events
				.filter((x) => x.registerCode?.startsWith('ITV-'))
				.map((x) => ({
					'interview id': x.registerCode!,
					'interview date': x.date ?? '',
					'interview roles': x.participantsLine,
					'interview topics': x.requirements.map((r) => r.refCode).join(', ') || x.title
				})),
			'Annex C. Observations on site': events
				.filter((x) => x.registerCode?.startsWith('OBV-'))
				.map((x) => ({
					'observation id': x.registerCode!,
					'observation date': x.date ?? '',
					'observation place': x.location ?? '',
					'observation topics': x.requirements.map((r) => r.refCode).join(', ') || x.title
				})),
			'Annex D. Request status': listEvidence(app, engagementId)
				.filter((x) => !x.proposed)
				.map((x) => ({
					'request id': x.refCode,
					'planned evidence': x.text,
					'request status': words.requestStatus[x.status] ?? x.status
				})),
			'Annex E. Abbreviations': [
				...[...new Map(scale.filter((v) => v.active).map((v) => [markOf(v), grade(v.code, v.label)]))].map(
					([m, g]) => ({
						abbreviation: m,
						'abbreviation meaning': g
					})
				),
				...Object.entries(words.abbreviations).map(([k, v]) => ({
					abbreviation: `${k}-nn`,
					'abbreviation meaning': v
				}))
			],
			'Annex F. Sign-off': members
				.filter((m) => m.role === 'lead_auditor' || m.role === 'reviewer')
				.map((m) => ({
					'sign-off role': words.signOffRoles[m.role] ?? m.role,
					'sign-off name': m.name,
					'sign-off date': ''
				}))
		},
		sections: {
			'6. Findings register': register.map((c) => ({
				values: {
					'finding id': c.finding!.refCode ?? '',
					grade: `${markOf(c.finding!.value!)} ${c.finding!.value!.label}${mark(c)}`,
					'requirement reference': c.refCode,
					title: `${c.title}${multi ? `, ${scopeOf(c)}` : ''}`,
					'what the requirement asks': requirementLine(c),
					'the evidence IDs and what each showed': `${evidenceOf(c).ids.join(', ')}${evidenceOf(c).ids.length ? ': ' : ''}${shown(c)}`,
					'the fact found': fact(c),
					'why this grade and not the neighbouring one':
						(c.finding!.statement ? c.finding!.rationale : null) || words.none,
					'advice, kept apart from the fact': c.finding!.recommendation || words.none,
					'how soon to act': c.finding!.priority ? words.priority[c.finding!.priority] : words.notStated
				},
				items: []
			})),
			'7. Corrective action plan': nc.map((c) => {
				const r = responses.get(c.finding!.id);
				return {
					values: {
						'finding id': c.finding!.refCode ?? '',
						grade: `${markOf(c.finding!.value!)} ${c.finding!.value!.label}${mark(c)}`,
						'requirement reference': c.refCode,
						title: `${c.title}${multi ? `, ${scopeOf(c)}` : ''}`,
						'the requirement that is not met': requirementLine(c),
						'the fact found': fact(c),
						'the evidence IDs and what each showed': `${evidenceOf(c).ids.join(', ')}${evidenceOf(c).ids.length ? ': ' : ''}${shown(c)}`,
						'accepted or disputed': r?.decision ?? '',
						correction: r?.correction ?? '',
						'root cause': r?.rootCause ?? '',
						'corrective action': r?.action ?? '',
						owner: r?.owner ?? '',
						'due date': r?.dueDate ?? ''
					},
					items: []
				};
			})
		}
	});
	// The overview of the HTML report (#238): every requirement with its result, criteria and priority.
	const toneOf = (c: (typeof cards)[number]): OverviewRow['tone'] =>
		isExcluded(c) || !isIncluded(c)
			? 'neutral'
			: c.finding!.value!.code === 'na'
				? 'warn'
				: ((c.finding!.value!.tone as OverviewRow['tone']) ?? 'neutral');
	const resultOf = (c: (typeof cards)[number]) =>
		isExcluded(c) ? words.excluded : isIncluded(c) ? gradeOf(c) : words.notConcluded;
	const overviewRows: OverviewRow[] = cards.map((c) => ({
		id: rowId.get(c.unitId)!,
		requirement: `${c.refCode} ${c.title}${multi ? `, ${scopeOf(c)}` : ''}`,
		source: c.sourceCode,
		result: resultOf(c),
		tone: toneOf(c),
		finding: isIncluded(c) && register.includes(c) ? (c.finding!.refCode ?? '') : '',
		priority:
			isIncluded(c) && register.includes(c) && c.finding!.priority ? words.priority[c.finding!.priority] : ''
	}));
	const toneByResult = new Map<string, OverviewRow['tone']>();
	for (const r of overviewRows) if (!toneByResult.has(r.result)) toneByResult.set(r.result, r.tone);
	const overview: ReportOverview = {
		verdict: basis.verdict || words.verdictMissing,
		results: [...counts]
			.filter(([, n]) => n > 0)
			.map(([result, n]) => ({ result, n, tone: toneByResult.get(result) ?? 'neutral' })),
		rows: overviewRows
	};
	return {
		overview,
		markdown: tidyTables(markdown),
		language: e.reportLanguage,
		translated,
		approved: cards.filter((c) => c.finding?.status === 'approved').length,
		drafts: draftCount,
		units: cards.length,
		draft: isDraft,
		matrix: inAnnex
			? {
					file: annexFile,
					rows: [
						['ID', 'Requirement', 'Source', 'Evidence', 'Status', 'Finding'],
						...matrixRows.map((r) => [
							r['requirement id'],
							r.requirement,
							r.source,
							r['evidence ids'],
							r.status,
							r['finding id']
						])
					]
				}
			: null,
		cap: nc.map((c) => ({
			finding: c.finding!.refCode ?? '',
			grade: `${markOf(c.finding!.value!)} ${c.finding!.value!.label}`,
			requirement: `${c.refCode} ${c.title}`,
			statement: fact(c),
			evidence: evidenceOf(c).ids.join(', ')
		}))
	};
}

/** Above this many rows the results matrix is a spreadsheet annex (#165). */
export const MATRIX_ROWS = 100;

/** A table that has its header and no rows is dropped, so an empty annex reads as a heading alone. */
function tidyTables(markdown: string): string {
	return markdown.replace(/^(\|[^\n]*\|)\n(\| (?:-+ \| )*-+ \|)\n(?!\|)/gm, '').replace(/\| {2}\|/g, '| |');
}

/** The auditee's answer to one non-conformity (#166), as the report shows it. */
export interface CapResponse {
	decision: string;
	correction: string;
	rootCause: string;
	action: string;
	owner: string;
	dueDate: string;
}

export interface FindingsReportOptions {
	includeDrafts?: boolean;
	/** The version this report is (#165, #166). */
	version?: string;
	/** The change log, oldest first. */
	changes?: { version: string; date: string; change: string }[];
	/** The auditee's answers per finding id (#166). */
	responses?: Map<string, CapResponse>;
	/** The name of the spreadsheet annex, when the matrix goes there. */
	matrixFile?: string;
	/** Above how many rows the matrix goes to the annex; MATRIX_ROWS unless a test asks otherwise. */
	matrixLimit?: number;
}

export async function exportFindingsReport(
	app: AppDatabase,
	actor: Actor,
	filesDir: string,
	engagementId: string,
	format: FindingsFormat,
	options: FindingsReportOptions = {},
	today = new Date()
) {
	const date = today.toISOString().slice(0, 10);
	const base = options.includeDrafts ? 'findings-report-draft' : 'findings-report';
	const matrixFile = `${base}-matrix-${date}.xlsx`;
	const r = buildFindingsReport(app, engagementId, { ...options, matrixFile }, today);
	if (r.matrix) {
		const e = getEngagement(app, engagementId);
		await registerGeneratedArtifact(app, actor, filesDir, engagementId, {
			title: `${e.name}: results matrix (${date})`,
			filename: matrixFile,
			mimeType: XLSX,
			bytes: await makeSpreadsheet({ Results: r.matrix.rows }),
			text: r.matrix.rows.map((row) => row.join(' | ')).join('\n'),
			language: r.language
		});
	}
	if (format === 'html') {
		const title = r.markdown.split('\n')[0]!.replace(/^#\s*/, '').replace(/\\/g, '');
		const html = findingsHtml(r, readReportStyle(app));
		return registerGeneratedArtifact(app, actor, filesDir, engagementId, {
			title: `${title} (${date})`,
			filename: `${r.draft ? 'findings-report-draft' : 'findings-report'}-${date}.html`,
			mimeType: 'text/html',
			bytes: new TextEncoder().encode(html),
			text: r.markdown,
			language: r.language
		});
	}
	return store(
		app,
		actor,
		filesDir,
		engagementId,
		r,
		format,
		r.draft ? 'findings-report-draft' : 'findings-report',
		today
	);
}

/** The findings report as one HTML file (#238), in the report language. */
export function findingsHtml(r: FindingsReport, style?: ReportStyle): string {
	const { words } = findingsWords(r.language);
	return findingsReportHtml({
		markdown: r.markdown,
		language: r.language,
		overview: r.overview,
		style,
		words: {
			...words.html,
			columns: {
				finding: words.columns.finding,
				requirement: words.columns.requirement,
				source: words.columns.source
			},
			priorities: [words.priority.high, words.priority.medium, words.priority.low]
		}
	});
}

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * The corrective action plan template for the auditee (#165): every non-conformity as described in the
 * report, with the columns they fill in, as a spreadsheet to send and get back.
 */
export async function exportCapTemplate(
	app: AppDatabase,
	actor: Actor,
	filesDir: string,
	engagementId: string,
	options: { includeDrafts?: boolean } = {},
	today = new Date()
) {
	const r = buildFindingsReport(app, engagementId, options, today);
	if (!r.cap.length)
		throw new ValidationError('There is no non-conformity in the report, so no action plan to fill in.');
	const e = getEngagement(app, engagementId);
	const date = today.toISOString().slice(0, 10);
	const rows: (string | null)[][] = [
		[
			'Finding',
			'Grade',
			'Requirement',
			'Statement',
			'Evidence',
			'Accepted or disputed',
			'Correction',
			'Root cause',
			'Corrective action',
			'Owner',
			'Due date'
		],
		...r.cap.map((c) => [c.finding, c.grade, c.requirement, c.statement, c.evidence, '', '', '', '', '', ''])
	];
	return registerGeneratedArtifact(app, actor, filesDir, engagementId, {
		title: `${e.name}: corrective action plan to fill in (${date})`,
		filename: `corrective-action-plan-${date}.xlsx`,
		mimeType: XLSX,
		bytes: await makeSpreadsheet({ 'Action plan': rows }),
		text: rows.map((row) => row.join(' | ')).join('\n'),
		language: r.language
	});
}

export interface ReportCheck {
	key: 'verdict' | 'findings' | 'conformities' | 'scope' | 'advice' | 'control';
	ok: boolean;
	/** What the check asks, as the guide says it. */
	label: string;
	/** What fails, in words; empty when the check passes. */
	problems: string[];
	/** Where to fix it, relative to /e/:e. */
	fix: string;
	/** The problems that are a gap in one finding, fixed right in the check (#194); each is also in problems. */
	gaps: {
		findingId: string;
		/** Its assessment unit, for AI to draft this one finding's gap (#200). */
		unitId: string;
		name: string;
		gap: FindingGap;
		text: string;
		proposedStatement: string | null;
		proposedLimitationIds: string[];
	}[];
}

/**
 * The six checks before the report goes out (#165), from "What a good audit report looks like": page
 * one states the verdict and the counts; every finding has a requirement, evidence IDs, a statement and
 * a grade; every conformity has evidence; scope, exclusions and limitations are written; advice is kept
 * apart from fact; version, date, authors, distribution and sign-off are on the document.
 */
export function reportChecks(
	app: AppDatabase,
	engagementId: string,
	options: { includeDrafts?: boolean } = {}
): ReportCheck[] {
	const e = getEngagement(app, engagementId);
	const b = e.reportBasis;
	const cards = unitCards(app, engagementId);
	// Excluded requirements (#201) are outside the opinion: nothing more is asked of them.
	const excluded = cards.filter((c) => !!c.excludedReason);
	const included = cards.filter(
		(c) =>
			!c.excludedReason &&
			c.finding?.value &&
			(c.finding.status === 'approved' || (!!options.includeDrafts && c.finding.status === 'draft'))
	);
	// Evidence behind a finding, as the report cites it: a confirmed document or what an interview,
	// site visit or test showed (#163).
	const eventCode = new Map(listEvents(app, engagementId).map((x) => [x.id, x.registerCode]));
	const itemEvent = new Map(listEvidence(app, engagementId).map((x) => [x.id, x.eventId]));
	const confirmedEvidence = (c: (typeof cards)[number]) => {
		const cited = c.finding!.evidenceItemIds;
		return c.evidence.some(
			(x) =>
				(!cited.length || cited.includes(x.id)) &&
				(x.status === 'received' || x.status === 'partial') &&
				(x.links.some((l) => l.status === 'confirmed') || !!eventCode.get(itemEvent.get(x.id) ?? ''))
		);
	};
	const name = (c: (typeof cards)[number]) => `${c.finding!.refCode ?? ''} ${c.refCode}`.trim();
	const graded = included.filter((c) => !['c', 'cp', 'cn', 'na'].includes(c.finding!.value!.code));
	const conforms = included.filter((c) => ['c', 'cp', 'cn'].includes(c.finding!.value!.code));
	const notVerified = included.filter((c) => c.finding!.value!.code === 'na');
	const members = listMembers(app, engagementId);
	const gap = (c: (typeof cards)[number], g: FindingGap, text: string) => ({
		findingId: c.finding!.id,
		unitId: c.unitId,
		name: name(c),
		gap: g,
		text,
		proposedStatement: c.finding!.proposedStatement,
		proposedLimitationIds: c.finding!.proposedLimitationIds
	});
	const statementGaps = included
		.filter((c) => gapsOf(c.finding!).includes('statement'))
		.map((c) => gap(c, 'statement', `${name(c)} has no statement.`));
	// A statement that gives advice is fixed in the list too (#236).
	const adviceGaps = included
		.filter((c) => gapsOf(c.finding!).includes('advice'))
		.map((c) => gap(c, 'advice', `${name(c)}: the statement gives advice; move it to the recommendation.`));
	const limitationGaps = notVerified
		.filter((c) => gapsOf(c.finding!).includes('limitations'))
		.map((c) => gap(c, 'limitations', `${name(c)} is Not verified without a limitation.`));
	const check = (
		key: ReportCheck['key'],
		label: string,
		problems: string[],
		fix: string,
		gaps: ReportCheck['gaps'] = []
	): ReportCheck => ({
		key,
		label,
		ok: problems.length + gaps.length === 0,
		problems: [...gaps.map((g) => g.text), ...problems],
		fix,
		gaps
	});
	return [
		check(
			'verdict',
			'Page one states the verdict and the counts, and they match the matrix.',
			[
				...(!b.verdict ? ['The verdict is not written.'] : []),
				...(cards.length - excluded.length - included.length
					? [
							`${cards.length - excluded.length - included.length} of ${cards.length - excluded.length} requirements are not concluded yet.`
						]
					: [])
			],
			''
		),
		check(
			'findings',
			'Every finding has a requirement, evidence IDs, a statement and a grade.',
			graded.filter((c) => !confirmedEvidence(c)).map((c) => `${name(c)} cites no confirmed evidence.`),
			'/findings/matrix',
			statementGaps
		),
		check(
			'conformities',
			'Every “conforms” has evidence behind it.',
			conforms
				.filter((c) => !confirmedEvidence(c))
				.map((c) => `${name(c)} conforms without confirmed evidence.`),
			'/findings/matrix'
		),
		check(
			'scope',
			'Scope, exclusions and limitations are written down.',
			[
				...(!b.objective ? ['The objective is not written.'] : []),
				// Requirements the auditor excluded state exclusions of their own (#201).
				...(!b.exclusions && !excluded.length
					? ['The exclusions are not written (say “None” if nothing was left out).']
					: [])
			],
			'',
			limitationGaps
		),
		check(
			'advice',
			'Recommendations sit apart from findings; owner and date are left for the auditee.',
			[],
			'',
			adviceGaps
		),
		check(
			'control',
			'Version, date, authors, distribution and sign-off are on the document.',
			[
				...(!b.distribution ? ['The distribution is not written.'] : []),
				...(!b.classification ? ['The classification is not written.'] : []),
				...(!members.some((m) => m.role === 'lead_auditor') ? ['No lead auditor to sign off.'] : [])
			],
			''
		)
	];
}
