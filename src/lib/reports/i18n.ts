/**
 * Report-language versions of the template lines and the words the app fills in. A language without
 * an entry falls back to English, and the screen says so. Content (titles, evidence, names) is never
 * translated: it is shown as the auditor wrote it.
 */

export interface PlanWords {
	status: Record<'draft' | 'sent' | 'agreed', string>;
	formats: Record<string, string>;
	noEndDate: string;
	noDate: string;
	toBeAgreed: string;
	firstVersion: string;
	purpose: (auditee: string, sources: string) => string;
	singleScope: (auditee: string) => string;
	allScopes: string;
	added: string;
	changed: string;
	removed: string;
	since: (date: string) => string;
	nothing: string;
	notCovered: string;
	/** "What to prepare": documents the auditors already have (#83). */
	alreadyReceived: (documents: string) => string;
}

const EN: PlanWords = {
	status: { draft: 'draft', sent: 'sent for agreement', agreed: 'agreed' },
	formats: {
		interview: 'Interview',
		walkthrough: 'Walkthrough',
		document_review: 'Document review',
		technical_test: 'Technical test',
		site_visit: 'Site visit',
		opening_meeting: 'Opening meeting',
		closing_meeting: 'Closing meeting',
		daily_summary: 'Daily summary',
		other: 'Other'
	},
	noEndDate: 'end date to be agreed',
	noDate: 'date to be agreed',
	toBeAgreed: 'to be agreed',
	firstVersion: 'First version.',
	purpose: (a, s) => `This audit assesses how ${a} meets the selected requirements of ${s}.`,
	singleScope: (a) => `The audit covers ${a} as a whole.`,
	allScopes: 'All scopes',
	added: 'Added',
	changed: 'Changed',
	removed: 'Removed',
	since: (d) => `Compared with the version of ${d}:`,
	nothing: 'No changes to events since the previous version.',
	notCovered: 'not yet in any event',
	alreadyReceived: (d) => `Already received, no need to send again: ${d}.`
};

const LV: PlanWords = {
	status: { draft: 'melnraksts', sent: 'nosūtīts saskaņošanai', agreed: 'saskaņots' },
	formats: {
		interview: 'Intervija',
		walkthrough: 'Procesa apskate',
		document_review: 'Dokumentu pārbaude',
		technical_test: 'Tehniskā pārbaude',
		site_visit: 'Apmeklējums uz vietas',
		opening_meeting: 'Atklāšanas sanāksme',
		closing_meeting: 'Noslēguma sanāksme',
		daily_summary: 'Dienas kopsavilkums',
		other: 'Cits'
	},
	noEndDate: 'beigu datums jāsaskaņo',
	noDate: 'datums jāsaskaņo',
	toBeAgreed: 'jāvienojas',
	firstVersion: 'Pirmā versija.',
	purpose: (a, s) => `Audits novērtē, kā ${a} izpilda izvēlētās prasības: ${s}.`,
	singleScope: (a) => `Audits aptver ${a} kopumā.`,
	allScopes: 'Visi tvērumi',
	added: 'Pievienots',
	changed: 'Mainīts',
	removed: 'Izņemts',
	since: (d) => `Salīdzinājumā ar ${d} versiju:`,
	nothing: 'Kopš iepriekšējās versijas pasākumi nav mainīti.',
	notCovered: 'vēl nav iekļauta nevienā pasākumā',
	alreadyReceived: (d) => `Jau saņemts, atkārtoti sūtīt nav nepieciešams: ${d}.`
};

/** audit-plan-template.md, line by line. */
const PLAN_LINES_LV: Record<string, string> = {
	'# Audit plan': '# Audita plāns',
	'**Engagement:** {{engagement name}}': '**Audits:** {{engagement name}}',
	'**Auditee:** {{auditee}}': '**Auditējamā organizācija:** {{auditee}}',
	'**Audit period:** {{start date}} to {{end date}}': '**Audita periods:** {{start date}} līdz {{end date}}',
	'**Auditors:** {{auditors}}': '**Auditori:** {{auditors}}',
	'**Plan version:** {{date}} ({{draft | sent for agreement | agreed}})':
		'**Plāna versija:** {{date}} ({{draft | sent for agreement | agreed}})',
	'## Purpose and basis': '## Mērķis un pamats',
	'Audit criteria: {{sources and the selected requirements, by reference}}':
		'Audita kritēriji: {{sources and the selected requirements, by reference}}',
	'## Scope': '## Tvērums',
	'## Schedule': '## Grafiks',
	'| Date | Time | Event | Format | Duration | Participants (roles) | Requirements covered |':
		'| Datums | Laiks | Pasākums | Formāts | Ilgums | Dalībnieki (lomas) | Aptvertās prasības |',
	'## What to prepare': '## Kas jāsagatavo',
	'For each event, the records and documents the auditors expect to see. Having them ready keeps each session within its planned time.':
		'Katram pasākumam: ieraksti un dokumenti, ko auditori vēlas redzēt. Ja tie ir sagatavoti iepriekš, katra tikšanās iekļaujas plānotajā laikā.',
	'## Practical arrangements': '## Praktiskā informācija',
	"- Sessions may be recorded for the auditors' notes only: {{yes / no / to be agreed}}":
		'- Tikšanās var ierakstīt tikai auditoru piezīmēm: {{yes / no / to be agreed}}',
	'- Documents can be sent in advance to: {{contact}}': '- Dokumentus iepriekš var nosūtīt: {{contact}}',
	'- Changes to dates or participants: please tell {{lead auditor}} as early as possible.':
		'- Par izmaiņām datumos vai dalībniekos, lūdzu, iespējami agrāk informējiet: {{lead auditor}}.',
	'## Changes since the previous version': '## Izmaiņas kopš iepriekšējās versijas'
};

export function planWords(language: string): {
	words: PlanWords;
	lines: Record<string, string>;
	translated: boolean;
} {
	if (language === 'lv') return { words: LV, lines: PLAN_LINES_LV, translated: true };
	return { words: EN, lines: {}, translated: language === 'en' };
}

// ---- Post-event report (audit-event-debrief/assets/post-event-report-template.md)

export interface EventWords {
	formats: Record<string, string>;
	form: Record<string, string>;
	notProvided: string;
	partlyProvided: string;
	/** Closed as will not be provided (#193), with the reason. */
	willNotBeProvided: (reason: string) => string;
	noDate: string;
	noDateAgreed: string;
	nothing: string;
	nextEvent: (title: string, when: string) => string;
	sendTo: (who: string) => string;
}

const EVENT_EN: EventWords = {
	formats: EN.formats,
	form: {
		rule: 'document',
		record: 'record',
		observation: 'shown',
		technical: 'screen shown',
		testimony: 'explanation'
	},
	notProvided: 'not yet provided',
	partlyProvided: 'partly provided',
	willNotBeProvided: (r) => `will not be provided${r ? `: ${r}` : ''}`,
	noDate: 'date to be agreed',
	noDateAgreed: 'no date agreed',
	nothing: 'None.',
	nextEvent: (t, w) => `Next: ${t} (${w}). Please send outstanding items before then.`,
	sendTo: (w) => `Please send outstanding items to ${w}.`
};
const EVENT_LV: EventWords = {
	formats: LV.formats,
	form: {
		rule: 'dokuments',
		record: 'ieraksts',
		observation: 'parādīts',
		technical: 'parādīts ekrānā',
		testimony: 'skaidrojums'
	},
	notProvided: 'vēl nav iesniegts',
	partlyProvided: 'iesniegts daļēji',
	willNotBeProvided: (r) => `netiks iesniegts${r ? `: ${r}` : ''}`,
	noDate: 'datums jāsaskaņo',
	noDateAgreed: 'datums nav saskaņots',
	nothing: 'Nav.',
	nextEvent: (t, w) => `Nākamais: ${t} (${w}). Lūdzu, iesniedziet trūkstošo līdz tam.`,
	sendTo: (w) => `Lūdzu, trūkstošo nosūtiet: ${w}.`
};
const EVENT_LINES_LV: Record<string, string> = {
	'# Post-event report': '# Pārskats pēc tikšanās',
	'**Engagement:** {{engagement name}}': '**Audits:** {{engagement name}}',
	'**Event:** {{event title}} ({{format}})': '**Pasākums:** {{event title}} ({{format}})',
	'**Date and time:** {{date}} {{time}}': '**Datums un laiks:** {{date}} {{time}}',
	'**Participants:** {{roles, names if recorded}}': '**Dalībnieki:** {{roles, names if recorded}}',
	'**Auditors:** {{auditors}}': '**Auditori:** {{auditors}}',
	'## Topics covered': '## Aplūkotās tēmas',
	'## Received during the event': '## Saņemts tikšanās laikā',
	'| Item | Provided by | Form |': '| Pozīcija | Iesniedza | Veids |',
	'## Still outstanding': '## Vēl trūkst',
	'| Item | Needed for | Status |': '| Pozīcija | Nepieciešams | Statuss |',
	'## Agreed follow-ups': '## Norunātie turpmākie soļi',
	'| What | Who | By when |': '| Kas | Kurš | Līdz kad |',
	'## Next steps': '## Nākamie soļi',
	'*This report records what was covered and exchanged. It contains no audit findings; those are issued in the audit report.*':
		'*Šis pārskats fiksē aplūkoto un iesniegto. Tajā nav audita konstatējumu; tie tiek sniegti audita ziņojumā.*'
};

export function eventWords(language: string) {
	if (language === 'lv') return { words: EVENT_LV, lines: EVENT_LINES_LV, translated: true };
	return { words: EVENT_EN, lines: {}, translated: language === 'en' };
}

// ---- Findings report (audit-assurance-review/assets/findings-report-template.md)

export interface FindingsWords {
	draft: string;
	draftMark: string;
	noEndDate: string;
	none: string;
	notStated: string;
	/** The grade every conformity value prints as (#165). */
	conforms: string;
	notConcluded: string;
	notVerified: string;
	/** A requirement the auditor excluded from the audit scope, with the reason (#201). */
	excluded: string;
	excludedIntro: string;
	firstVersion: string;
	verdictMissing: string;
	conclusionMissing: string;
	numbers: (total: number, parts: string[]) => string;
	part: (n: number, grade: string) => string;
	topFindings: string;
	priorityActions: string;
	strengths: string;
	limitationsLine: (ids: string) => string;
	distributionLine: (who: string) => string;
	objective: string;
	scopes: string;
	exclusions: string;
	criteria: string;
	internalDocuments: string;
	gathered: string;
	team: string;
	independence: string;
	method: string;
	methodCounts: (events: string, documents: number) => string;
	/** Documents received after fieldwork that the auditor chose to name (#206). */
	lateEvidence: (list: string) => string;
	receivedOn: (date: string) => string;
	remote: string;
	limitationsIntro: string;
	matrixIntro: string;
	matrixInAnnex: (file: string) => string;
	totalsByArea: string;
	areaHeader: string;
	capIntro: string;
	forInformation: string;
	priority: Record<'high' | 'medium' | 'low', string>;
	abbreviations: Record<string, string>;
	requestStatus: Record<string, string>;
	signOffRoles: Record<string, string>;
	/** The HTML report's own words (#238): its overview, charts and links. */
	html: {
		overview: string;
		contents: string;
		verdict: string;
		byResult: string;
		bySource: string;
		byPriority: string;
		requirements: string;
		result: string;
		noPriority: string;
		showAll: string;
		showing: (n: number, of: number) => string;
		filtered: (what: string) => string;
		citedBy: string;
		top: string;
		priorityLabel: string;
		figures: { requirements: string; concluded: string; findings: string; nonconformities: string };
	};
	/** Column headings of the tables in parts 1 to 3 (#232). */
	columns: {
		finding: string;
		grade: string;
		requirement: string;
		found: string;
		reason: string;
		source: string;
		selected: string;
		document: string;
		version: string;
		date: string;
		event: string;
		kind: string;
		where: string;
	};
}

const FINDINGS_EN: FindingsWords = {
	html: {
		overview: 'Overview',
		contents: 'Contents',
		verdict: 'Verdict',
		byResult: 'Requirements by result',
		bySource: 'Results by criteria',
		byPriority: 'Findings by priority',
		requirements: 'Requirements',
		result: 'Result',
		noPriority: 'No priority',
		showAll: 'Show all',
		showing: (n, of) => `Showing ${n} of ${of}`,
		filtered: (what) => `Filtered: ${what}`,
		citedBy: 'Cited by',
		top: 'Back to the top',
		priorityLabel: 'Priority',
		figures: {
			requirements: 'Requirements',
			concluded: 'Concluded',
			findings: 'Findings',
			nonconformities: 'Non-conformities'
		}
	},
	columns: {
		finding: 'Finding',
		grade: 'Grade',
		requirement: 'Requirement',
		found: 'What was found',
		reason: 'Why it is excluded',
		source: 'Criteria',
		selected: 'Requirements selected',
		document: 'Document',
		version: 'Version',
		date: 'Date',
		event: 'Event',
		kind: 'Kind',
		where: 'Where'
	},
	draft: '(DRAFT)',
	draftMark: ' (draft)',
	noEndDate: 'open',
	none: 'None.',
	notStated: 'Not stated.',
	conforms: 'Conforms',
	notConcluded: 'Not concluded',
	notVerified: 'Not verified',
	excluded: 'Excluded',
	excludedIntro: 'Excluded from this audit, so outside the conformity opinion:',
	firstVersion: 'Draft for the auditee’s response',
	verdictMissing: 'The lead auditor has not written the verdict yet.',
	conclusionMissing: 'The lead auditor has not written the conclusion yet.',
	numbers: (total, parts) => `Of ${total} requirements: ${parts.join(', ')}.`,
	part: (n, grade) => `${n} ${grade.toLowerCase()}`,
	topFindings: 'Top findings',
	priorityActions: 'Priority actions',
	strengths: 'Strengths',
	limitationsLine: (ids) => `Limitations: ${ids}; see part 4.`,
	distributionLine: (who) => `Who may receive this report: ${who}`,
	objective: 'Objective',
	scopes: 'Scopes',
	exclusions: 'Exclusions',
	criteria: 'Criteria',
	internalDocuments: 'The auditee’s documents used',
	gathered: 'When and where evidence was gathered',
	team: 'Team',
	independence: 'Independence',
	method: 'Methods and sampling',
	methodCounts: (e, d) => `${e || 'no events held'}; ${d} documents reviewed.`,
	lateEvidence: (list) => `Evidence received after fieldwork was also considered: ${list}.`,
	receivedOn: (d) => `received ${d}`,
	remote: 'remote or not stated',
	limitationsIntro:
		'What could not be verified, and why. Each Not verified result in part 5 names its limitation.',
	matrixIntro: 'One row per requirement and scope, with the evidence behind its status.',
	matrixInAnnex: (f) => `The full matrix is in the spreadsheet annex ${f}. Totals by area:`,
	totalsByArea: 'Totals by area',
	areaHeader: 'Area',
	capIntro:
		'For every non-conformity, please answer in the table below it: whether you accept or dispute it, the correction, the root cause, the corrective action, the owner and the due date. We record the answers and issue the next version of this report.',
	forInformation: 'Observations and opportunities for improvement, for information:',
	priority: { high: 'High', medium: 'Medium', low: 'Low' },
	abbreviations: {
		DOC: 'Document',
		SYS: 'System record, export, screenshot or test',
		ITV: 'Interview',
		OBV: 'Observation on site',
		EV: 'Planned evidence (request)',
		F: 'Finding',
		L: 'Limitation',
		R: 'Requirement row of the results matrix',
		INT: 'Internal requirement of the auditee'
	},
	requestStatus: {
		planned: 'Requested',
		received: 'Received',
		partial: 'Partly received',
		promised: 'Promised',
		missing: 'Will not be provided'
	},
	signOffRoles: { lead_auditor: 'Lead auditor', auditor: 'Auditor', reviewer: 'Reviewer' }
};
const FINDINGS_LV: FindingsWords = {
	html: {
		overview: 'Pārskats',
		contents: 'Saturs',
		verdict: 'Vērtējums',
		byResult: 'Prasības pēc rezultāta',
		bySource: 'Rezultāti pēc kritērijiem',
		byPriority: 'Konstatējumi pēc prioritātes',
		requirements: 'Prasības',
		result: 'Rezultāts',
		noPriority: 'Prioritāte nav norādīta',
		showAll: 'Rādīt visu',
		showing: (n, of) => `Rāda ${n} no ${of}`,
		filtered: (what) => `Atlasīts: ${what}`,
		citedBy: 'Atsauces no',
		top: 'Uz sākumu',
		priorityLabel: 'Prioritāte',
		figures: {
			requirements: 'Prasības',
			concluded: 'Izvērtētas',
			findings: 'Konstatējumi',
			nonconformities: 'Neatbilstības'
		}
	},
	columns: {
		finding: 'Konstatējums',
		grade: 'Vērtējums',
		requirement: 'Prasība',
		found: 'Kas konstatēts',
		reason: 'Izslēgšanas iemesls',
		source: 'Kritēriji',
		selected: 'Izvēlētās prasības',
		document: 'Dokuments',
		version: 'Versija',
		date: 'Datums',
		event: 'Notikums',
		kind: 'Veids',
		where: 'Vieta'
	},
	draft: '(MELNRAKSTS)',
	draftMark: ' (melnraksts)',
	noEndDate: 'nav noteikts',
	none: 'Nav.',
	notStated: 'Nav norādīts.',
	conforms: 'Atbilst',
	notConcluded: 'Nav izvērtēts',
	notVerified: 'Nav pārbaudīts',
	excluded: 'Izslēgts',
	excludedIntro: 'Izslēgts no šī audita, tāpēc neietilpst atbilstības atzinumā:',
	firstVersion: 'Melnraksts auditējamās organizācijas atbildei',
	verdictMissing: 'Vadošais auditors vēl nav uzrakstījis vērtējumu.',
	conclusionMissing: 'Vadošais auditors vēl nav uzrakstījis secinājumu.',
	numbers: (total, parts) => `No ${total} prasībām: ${parts.join(', ')}.`,
	part: (n, grade) => `${grade}: ${n}`,
	topFindings: 'Galvenie konstatējumi',
	priorityActions: 'Prioritārās darbības',
	strengths: 'Stiprās puses',
	limitationsLine: (ids) => `Ierobežojumi: ${ids}; skatīt 4. daļu.`,
	distributionLine: (who) => `Ziņojumu drīkst saņemt: ${who}`,
	objective: 'Mērķis',
	scopes: 'Tvērumi',
	exclusions: 'Izņēmumi',
	criteria: 'Kritēriji',
	internalDocuments: 'Izmantotie auditējamās organizācijas dokumenti',
	gathered: 'Kad un kur iegūti pierādījumi',
	team: 'Komanda',
	independence: 'Neatkarība',
	method: 'Metodes un izlase',
	methodCounts: (e, d) => `${e || 'pasākumi nav notikuši'}; pārskatīti ${d} dokumenti.`,
	lateEvidence: (list) => `Ņemti vērā arī pēc lauka darba saņemtie pierādījumi: ${list}.`,
	receivedOn: (d) => `saņemts ${d}`,
	remote: 'attālināti vai nav norādīts',
	limitationsIntro:
		'Kas netika pārbaudīts un kāpēc. Katrs rezultāts “Nav pārbaudīts” 5. daļā norāda savu ierobežojumu.',
	matrixIntro: 'Viena rinda katrai prasībai un tvērumam, ar pierādījumiem, uz kuriem balstās statuss.',
	matrixInAnnex: (f) => `Pilna matrica ir izklājlapas pielikumā ${f}. Kopsummas pa jomām:`,
	totalsByArea: 'Kopsummas pa jomām',
	areaHeader: 'Joma',
	capIntro:
		'Katrai neatbilstībai lūdzam atbildēt tabulā zem tās: vai to pieņemat vai apstrīdat, korekcija, pamatcēlonis, korektīvā darbība, atbildīgais un termiņš. Mēs atbildes ierakstām un izdodam nākamo ziņojuma versiju.',
	forInformation: 'Novērojumi un uzlabojumu iespējas, zināšanai:',
	priority: { high: 'Augsta', medium: 'Vidēja', low: 'Zema' },
	abbreviations: {
		DOC: 'Dokuments',
		SYS: 'Sistēmas ieraksts, izraksts, ekrānuzņēmums vai tests',
		ITV: 'Intervija',
		OBV: 'Novērojums uz vietas',
		EV: 'Plānotais pierādījums (pieprasījums)',
		F: 'Konstatējums',
		L: 'Ierobežojums',
		R: 'Rezultātu matricas prasības rinda',
		INT: 'Auditējamās organizācijas iekšējā prasība'
	},
	requestStatus: {
		planned: 'Pieprasīts',
		received: 'Saņemts',
		partial: 'Daļēji saņemts',
		promised: 'Apsolīts',
		missing: 'Netiks iesniegts'
	},
	signOffRoles: { lead_auditor: 'Vadošais auditors', auditor: 'Auditors', reviewer: 'Recenzents' }
};
const FINDINGS_LINES_LV: Record<string, string> = {
	'# Audit report {{(DRAFT) if not all findings are approved}}':
		'# Audita ziņojums {{(DRAFT) if not all findings are approved}}',
	'**Engagement:** {{engagement name}}': '**Audits:** {{engagement name}}',
	'**Auditee:** {{auditee}}': '**Auditējamā organizācija:** {{auditee}}',
	'**Audit period:** {{start date}} to {{end date}}': '**Audita periods:** {{start date}} līdz {{end date}}',
	'**Report version:** {{report version}}': '**Ziņojuma versija:** {{report version}}',
	'**Report date:** {{date}}': '**Ziņojuma datums:** {{date}}',
	'**Authors:** {{auditors}}': '**Autori:** {{auditors}}',
	'**Classification:** {{classification}}': '**Klasifikācija:** {{classification}}',
	'**Distribution:** {{distribution}}': '**Izplatīšana:** {{distribution}}',
	'## 0. Document control': '## 0. Dokumenta kontrole',
	'| Version | Date | Change |': '| Versija | Datums | Izmaiņas |',
	'## 1. Executive summary': '## 1. Kopsavilkums vadībai',
	'## 2. Objective, scope and criteria': '## 2. Mērķis, tvērums un kritēriji',
	'## 3. Method, team and evidence base': '## 3. Metode, komanda un pierādījumu bāze',
	'### Grading scale': '### Vērtējuma skala',
	'| Mark | Grade | Means |': '| Apzīmējums | Vērtējums | Nozīme |',
	'## 4. Limitations': '## 4. Ierobežojumi',
	'| ID | What could not be verified | Why |': '| ID | Kas netika pārbaudīts | Kāpēc |',
	'## 5. Results per requirement': '## 5. Rezultāti pa prasībām',
	'| ID | Requirement | Source | Evidence | Status | Finding |':
		'| ID | Prasība | Avots | Pierādījumi | Statuss | Konstatējums |',
	'## 6. Findings register': '## 6. Konstatējumu reģistrs',
	'| Finding details | |': '| Konstatējuma apraksts | |',
	'| Requirement | {{what the requirement asks}} |': '| Prasība | {{what the requirement asks}} |',
	'| Evidence | {{the evidence IDs and what each showed}} |':
		'| Pierādījumi | {{the evidence IDs and what each showed}} |',
	'| Statement | {{the fact found}} |': '| Konstatējums | {{the fact found}} |',
	'| Why this grade | {{why this grade and not the neighbouring one}} |':
		'| Vērtējuma pamatojums | {{why this grade and not the neighbouring one}} |',
	'| Recommendation | {{advice, kept apart from the fact}} |':
		'| Ieteikums | {{advice, kept apart from the fact}} |',
	'| Priority | {{how soon to act}} |': '| Prioritāte | {{how soon to act}} |',
	'## 7. Corrective action plan': '## 7. Korektīvo darbību plāns',
	'| Non-conformity | |': '| Neatbilstība | |',
	'| Requirement | {{the requirement that is not met}} |':
		'| Prasība | {{the requirement that is not met}} |',
	'| Statement of the non-conformity | {{the fact found}} |':
		'| Neatbilstības apraksts | {{the fact found}} |',
	'| Objective evidence | {{the evidence IDs and what each showed}} |':
		'| Objektīvie pierādījumi | {{the evidence IDs and what each showed}} |',
	"| Auditee's response | |": '| Auditējamās organizācijas atbilde | |',
	'| Accepted or disputed | {{accepted or disputed}} |':
		'| Pieņemts vai apstrīdēts | {{accepted or disputed}} |',
	'| Correction | {{correction}} |': '| Korekcija | {{correction}} |',
	'| Root cause | {{root cause}} |': '| Pamatcēlonis | {{root cause}} |',
	'| Corrective action | {{corrective action}} |': '| Korektīvā darbība | {{corrective action}} |',
	'| Owner | {{owner}} |': '| Atbildīgais | {{owner}} |',
	'| Due date | {{due date}} |': '| Termiņš | {{due date}} |',
	'## 8. Conclusion': '## 8. Secinājums',
	'## Annex A. Evidence register': '## A pielikums. Pierādījumu reģistrs',
	'| ID | Title | Version | Date | Source |': '| ID | Nosaukums | Versija | Datums | Avots |',
	'## Annex B. Interviews': '## B pielikums. Intervijas',
	'| ID | Date | Roles | Topics |': '| ID | Datums | Lomas | Tēmas |',
	'## Annex C. Observations on site': '## C pielikums. Novērojumi uz vietas',
	'| ID | Date | Where | Topics |': '| ID | Datums | Vieta | Tēmas |',
	'## Annex D. Request status': '## D pielikums. Pieprasījumu statuss',
	'| ID | Planned evidence | Status |': '| ID | Plānotais pierādījums | Statuss |',
	'## Annex E. Abbreviations': '## E pielikums. Saīsinājumi',
	'| Abbreviation | Meaning |': '| Saīsinājums | Nozīme |',
	'## Annex F. Sign-off': '## F pielikums. Apstiprinājums',
	'| Role | Name | Date | Signature |': '| Loma | Vārds | Datums | Paraksts |'
};

export function findingsWords(language: string) {
	if (language === 'lv') return { words: FINDINGS_LV, lines: FINDINGS_LINES_LV, translated: true };
	return { words: FINDINGS_EN, lines: {}, translated: language === 'en' };
}
