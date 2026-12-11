/**
 * The guide's content (#84): what to do in each step of an audit and how to connect an AI assistant.
 * One source for the in-app guide (/guide), the first-time welcome and the standalone page
 * (standalone.ts), so they cannot drift apart. Plain data: no imports, and only type syntax that
 * Node strips, so scripts can load it too.
 *
 * Text may mark **bold** spans, and {mcp} stands for the instance's MCP address.
 */

export interface GuideScreen {
	/** "Set-up, Requirements": destination and tab as the app names them. */
	label: string;
	/** Path below /e/:e. */
	path: string;
}

export type SubstepKey =
	| 'details'
	| 'documents'
	| 'requirements'
	| 'scopes'
	| 'roles'
	| 'risks'
	| 'extract'
	| 'review'
	| 'inputs'
	| 'draft'
	| 'coverage'
	| 'agree'
	| 'hold'
	| 'inbox'
	| 'report'
	| 'propose'
	| 'approve'
	| 'export';

/**
 * One substep of the audit path: a thing a person does, on one screen (#115). `screen` is a path below
 * /e/:e as in the step's `screens`; Home's path, the guide's Go button and the path bar open it. A
 * screen also covers the pages below it: /run/events covers an event's own page. Its number ("1.2") is
 * the step's number and its place in the step.
 */
export interface Substep {
	key: SubstepKey;
	/** Short, for Home and the path bar: "Collect the auditee's documents". */
	title: string;
	/** What the person does, for the guide. */
	text: string;
	screen: string;
}

export interface GuideStep {
	key: 'setup' | 'rules' | 'plan' | 'run' | 'conclude';
	number: number;
	title: string;
	/** One line under the title. */
	summary: string;
	/** The substeps, in the order the work is done. */
	subs: Substep[];
	ai: string[];
	decide: string;
	done: string;
	tip?: string;
	screens: GuideScreen[];
}

export const GUIDE_INTRO =
	'AI does the groundwork and you make the calls. An audit runs in five steps; open any of them at any time.';

export const RULES: { title: string; text: string }[] = [
	{
		title: 'AI only proposes',
		text: 'Roles, risks, internal requirements, drafted meetings, evidence links and findings arrive as proposals. You accept, edit or reject each one.'
	},
	{
		title: 'Everything is versioned',
		text: 'Every change records who made it and on whose behalf. Nothing is overwritten: open History on any item to see or revert it.'
	},
	{
		title: 'Evidence before conclusions',
		text: 'Missing evidence means no reasonable assurance, never a non-conformity. Only a person approves a finding.'
	}
];

export interface PrepareItem {
	text: string;
	/** Only an admin can do it. */
	admin?: boolean;
	/** Where in the app, outside an engagement. */
	link?: { label: string; href: string };
}

export const PREPARE: { title: string; summary: string; items: PrepareItem[] } = {
	title: 'Before you start',
	summary: 'Once per instance: people, the library and AI.',
	items: [
		{
			text: 'Add your colleagues. Each person signs in as themselves, so the history shows who did what.',
			admin: true,
			link: { label: 'Settings, Users', href: '/settings/users' }
		},
		{
			text: 'Check that the library holds the laws and standards you audit against. Import others from a document or a YAML file.',
			link: { label: 'Library', href: '/library' }
		},
		{
			text: 'Connect the in-app AI to a model: a cloud model, or a local one when documents must stay on your own infrastructure. Without it the AI buttons stay off; everything else works by hand or through your own assistant.',
			admin: true,
			link: { label: 'Settings, AI', href: '/settings/ai' }
		},
		{
			text: 'Connect your own assistant, Claude or ChatGPT, so it can work on the same records.',
			link: { label: 'Connect your AI', href: '/guide/connect' }
		}
	]
};

export const STEPS: GuideStep[] = [
	{
		key: 'setup',
		number: 1,
		title: 'Set up',
		summary: 'Say what is audited, and against what.',
		subs: [
			{
				key: 'details',
				title: 'Engagement details',
				text: 'Create the engagement: the auditee, the dates, the working language and the report language. Change them under **Edit details** on Home.',
				screen: ''
			},
			{
				key: 'documents',
				title: "Collect the auditee's documents",
				text: "Upload the auditee's documents in one go: policies, procedures, registers, the Statement of Applicability, screenshots and records. Each document needs a kind: confirm the kind AI recognised, or set it yourself.",
				screen: '/setup/documents'
			},
			{
				key: 'requirements',
				title: 'Select requirements',
				text: "Select the requirements from the library for the auditee's role, for example NIS 2 Article 21 for an important entity, or ISO 27001 Annex A. Rules the documents refer to that the library lacks are offered for import.",
				screen: '/setup/requirements'
			},
			{
				key: 'scopes',
				title: 'Decide the scopes',
				text: 'Choose one scope or several, such as the sites the documents name. With several, say per requirement whether it gets one finding or one per scope.',
				screen: '/setup/scopes'
			},
			{
				key: 'roles',
				title: "Record the auditee's roles",
				text: "Record the auditee's roles: who owns what.",
				screen: '/setup/auditee'
			},
			{
				key: 'risks',
				title: 'Record the risks',
				text: 'Record at least one risk, from the risk register among the documents where there is one. Risks set how critical each requirement is.',
				screen: '/setup/risks'
			}
		],
		ai: [
			"**Recognise documents** proposes each document's kind, such as policy, risk register, incident register or Statement of Applicability, and notes the external rules and the sites it names.",
			"**Derive roles from documents** proposes the auditee's roles with the document each was found in.",
			'**Extract risks** reads the risk register found among the documents, or one you upload (PDF, Excel, Word, CSV or Markdown). With web search on, it also proposes recent risks the register lacks.',
			'For ISO 27001 and 27701, **Check scope against SoA** flags selected controls the Statement of Applicability excludes or does not list.'
		],
		decide:
			'Which requirements and scopes are in the audit, which kinds, roles and risks you accept, and which rules the documents refer to are worth importing.',
		done: 'Every document has a kind, requirements are selected, scope handling is set, and at least one role and one risk are recorded.',
		tip: 'Upload everything at the start. A risk register or SoA among the documents is used later on Risks and Requirements, so nobody asks for it twice.',
		screens: [
			{ label: 'Home', path: '' },
			{ label: 'Set-up, Documents', path: '/setup/documents' },
			{ label: 'Set-up, Requirements', path: '/setup/requirements' },
			{ label: 'Set-up, Scopes', path: '/setup/scopes' },
			{ label: 'Set-up, Auditee', path: '/setup/auditee' },
			{ label: 'Set-up, Risks', path: '/setup/risks' }
		]
	},
	{
		key: 'rules',
		number: 2,
		title: "The auditee's own rules",
		summary: 'Turn their policies and procedures into rules you can test.',
		subs: [
			{
				key: 'extract',
				title: 'Extract internal requirements',
				text: 'Have the policies and procedures read for the rules the auditee set for itself, each mapped to the selected requirements it implements. Add one by hand where AI is off.',
				screen: '/setup/documents'
			},
			{
				key: 'review',
				title: 'Review internal requirements',
				text: 'Review each proposed internal requirement: its quote, its section and the requirement it implements. Accept, edit or reject; select several to decide together. When the auditee sends a new version, use **Upload new version** on the old document, so its rules are checked against the new text.',
				screen: '/setup/documents'
			}
		],
		ai: [
			'**Extract requirements** proposes the rules the auditee set for itself, each with an exact quote and section.',
			'After a new version, **Recheck against new version** compares every rule that needs review and proposes an update or a removal, with the reason.'
		],
		decide: 'Which rules are real obligations worth testing. A rule counts only after you accept it.',
		done: 'At least one internal requirement is confirmed and none is left proposed.',
		tip: 'Audited this auditee before? **Carry them over** brings in the accepted rules of the earlier engagement.',
		screens: [{ label: 'Set-up, Documents', path: '/setup/documents' }]
	},
	{
		key: 'plan',
		number: 3,
		title: 'Plan',
		summary: 'Agree who you meet, when, and what you need to see.',
		subs: [
			{
				key: 'inputs',
				title: 'Enter the planning inputs',
				text: 'Enter the planning inputs first: fieldwork days, working hours, lunch, about how many meetings, and exceptions.',
				screen: '/plan/events'
			},
			{
				key: 'draft',
				title: 'Draft and review the events',
				text: 'Review the drafted events and the evidence planned for each. Edit, accept or remove them.',
				screen: '/plan/events'
			},
			{
				key: 'coverage',
				title: 'Check coverage',
				text: 'On Coverage, make sure every requirement is in an event, or remove it from the audit scope with a reason.',
				screen: '/plan/coverage'
			},
			{
				key: 'agree',
				title: 'Send and agree the plan',
				text: 'Export the audit plan as Word or PDF, send it, and mark the plan as sent, then agreed.',
				screen: '/plan/document'
			}
		],
		ai: [
			'**Draft plan** fits the meetings into the fieldwork time: an opening meeting, a closing meeting, daily summaries and ten minutes for notes after each meeting, with the evidence to collect at each.',
			'Documents you already have are linked to the evidence they answer, so the plan asks the auditee only for what is missing.'
		],
		decide: 'The plan and its status (draft, sent, agreed). No AI can change the plan status.',
		done: 'The plan is agreed and evidence is planned.',
		screens: [
			{ label: 'Plan, Events', path: '/plan/events' },
			{ label: 'Plan, Coverage', path: '/plan/coverage' },
			{ label: 'Plan, Audit plan', path: '/plan/document' }
		]
	},
	{
		key: 'run',
		number: 4,
		title: 'Run',
		summary: 'Collect the evidence, meeting by meeting. Built for a phone.',
		subs: [
			{
				key: 'hold',
				title: 'Hold the meetings',
				text: "Open today's event and choose **Mark held** when it starts. Take notes as you go: type / for a promise, a suspected issue or a document, and @ to mention a requirement, a role, a document or planned evidence. Add files and photos, and set each planned evidence item to received, partly received, promised or will not be provided (with the reason).",
				screen: '/run/today'
			},
			{
				key: 'inbox',
				title: 'Link what arrives later',
				text: 'Link what arrives later, such as transcripts and promised documents, from the inbox.',
				screen: '/run/inbox'
			},
			{
				key: 'report',
				title: 'Close the open evidence',
				text: 'Close what is still open: on Run, Evidence, mark what the auditee will not provide, with the reason, and record it as a limitation. If the people who attended should have it, export the post-event report: what was received, what is outstanding, who promised what. It is optional and does not hold the step open.',
				screen: '/run/events'
			}
		],
		ai: [
			'**Process event materials** links notes, files and transcripts to the planned evidence, with the place in the document.',
			'Through your own assistant, bring in the transcript from your meeting or recording tool; it lands in Run, Inbox.'
		],
		decide:
			'Whether each link really supports the evidence: supports, partly supports or contradicts. Suspected issues stay with you and never appear in what the auditee receives.',
		done: 'Every event is held, and no planned evidence is still planned or promised: each is received, partly received or will not be provided.',
		screens: [
			{ label: 'Run, Today', path: '/run/today' },
			{ label: 'Run, All events', path: '/run/events' },
			{ label: 'Run, Inbox', path: '/run/inbox' }
		]
	},
	{
		key: 'conclude',
		number: 5,
		title: 'Conclude',
		summary: 'Decide what the evidence shows, requirement by requirement.',
		subs: [
			{
				key: 'propose',
				title: 'Review the proposed findings',
				text: 'Open Findings: one card per requirement and scope, with its evidence, internal rules and suspected issues. Review each proposed finding and its rationale. Accept it as a draft, edit it or reject it.',
				screen: '/findings/matrix'
			},
			{
				key: 'approve',
				title: 'Approve the findings',
				text: 'Approve each finding. Approval locks it; reopen it if something changes.',
				screen: '/findings/to-approve'
			},
			{
				key: 'export',
				title: 'Export the findings report',
				text: 'On Conclusions, fix what each requirement still lacks: a limitation, a statement, evidence that came after fieldwork (AI redrafts the finding from it). Then, on Report, write the verdict and the other parts the report states, check it part by part as it will print, and export it. It holds approved findings only.',
				screen: '/findings/report'
			}
		],
		ai: [
			'**Propose findings** drafts a finding with a rationale that cites the evidence, for one requirement or for all that have none.'
		],
		decide: 'Every finding. Only a person approves, and only in the app.',
		done: 'Every requirement and scope has an approved finding, and the findings report is exported.',
		tip: 'Evidence incomplete? The honest finding is **No reasonable assurance**. A suspected issue blocks a proposal of conformity.',
		screens: [
			{ label: 'Findings, Conclusions, Matrix', path: '/findings/matrix' },
			{ label: 'Findings, To approve', path: '/findings/to-approve' },
			{ label: 'Findings, Conclusions', path: '/findings/conclusions' },
			{ label: 'Findings, Report', path: '/findings/report' }
		]
	}
];

/**
 * The explainer video (#106, v3): 2:57, narrated, served by the instance itself from static/media. Its
 * chapters line up with the steps, so each step's page plays its own part.
 */
export interface VideoChapter {
	key: 'intro' | 'where' | 'library' | GuideStep['key'] | 'assistant' | 'result';
	title: string;
	/** Seconds. */
	start: number;
	end: number;
}

export const VIDEO = {
	src: '/media/explainer.mp4',
	poster: '/media/explainer-poster.jpg',
	captions: '/media/explainer.en.vtt',
	title: 'How mcp-audit works',
	duration: 177,
	chapters: [
		{ key: 'intro', title: 'AI proposes, you decide', start: 0, end: 29.8 },
		{ key: 'where', title: 'Your AI, your choice', start: 29.8, end: 53.2 },
		{ key: 'library', title: 'The library', start: 53.2, end: 66.6 },
		{ key: 'setup', title: 'Set up', start: 66.6, end: 87 },
		{ key: 'rules', title: "The auditee's own rules", start: 87, end: 102.2 },
		{ key: 'plan', title: 'Plan', start: 102.2, end: 117.2 },
		{ key: 'run', title: 'Run', start: 117.2, end: 133.3 },
		{ key: 'conclude', title: 'Conclude', start: 133.3, end: 151.6 },
		{ key: 'assistant', title: 'Ask your own assistant', start: 151.6, end: 164.2 },
		{ key: 'result', title: 'The result', start: 164.2, end: 177 }
	] satisfies VideoChapter[]
};

export function chapterOf(key: VideoChapter['key']): VideoChapter {
	return VIDEO.chapters.find((c) => c.key === key)!;
}

/** "1:11" */
export function clock(seconds: number): string {
	const s = Math.round(seconds);
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function stepByKey(key: string | null | undefined): GuideStep | null {
	return STEPS.find((s) => s.key === key) ?? null;
}

/** The screen's label as the app names it: "Plan, Events". */
export function screenLabel(step: GuideStep, path: string): string {
	return step.screens.find((x) => x.path === path)?.label ?? 'Home';
}

/** Does the screen at `path` (below /e/:e) cover `screen`? A screen covers the pages below it. */
export function covers(screen: string, path: string): boolean {
	return screen === '' ? path === '' || path === '/' : path === screen || path.startsWith(`${screen}/`);
}

/** Every substep of the path in order, with its number ("1.2") and its step. */
export const SUBSTEPS: { step: GuideStep; sub: Substep; number: string }[] = STEPS.flatMap((step) =>
	step.subs.map((sub, i) => ({ step, sub, number: `${step.number}.${i + 1}` }))
);

export function substepByKey(key: string | null | undefined) {
	return SUBSTEPS.find((x) => x.sub.key === key) ?? null;
}

/** The substeps done on the screen at `path` (below /e/:e), in path order. */
export function substepsOn(path: string) {
	return SUBSTEPS.filter((x) => covers(x.sub.screen, path));
}

/** The steps in one line, for the welcome. */
export const STEPS_LINE = STEPS.map((s) => s.title).join(' → ');

export interface ClientStep {
	text: string;
	/** A command or configuration to copy; {mcp} is replaced. */
	code?: string;
}

export interface GuideClient {
	key: 'claude' | 'chatgpt' | 'claude-code' | 'claude-desktop';
	label: string;
	/** `public`: the assistant's servers call the app, so it needs a public https address and signs in. `token`: runs on your computer with an access token. */
	needs: 'public' | 'token';
	summary: string;
	/** Shown as a warning badge and sentence, for steps not tried on a real account. */
	unverified?: string;
	steps: ClientStep[];
	notes: string[];
}

export const TOKEN_STEP =
	'In mcp-audit, open **Settings, Access tokens** and choose **Create token**. Name it after the place it is used and copy it: it is shown once.';

export const CLIENTS: GuideClient[] = [
	{
		key: 'claude',
		label: 'Claude',
		needs: 'public',
		summary: 'claude.ai, Claude Desktop and the mobile apps, as a custom connector. You sign in; no token.',
		steps: [
			{ text: 'In Claude, open **Settings, Connectors** and choose **Add custom connector**.' },
			{
				text: 'Name it mcp-audit and enter the address below. Leave the advanced OAuth fields empty: Claude registers itself.',
				code: '{mcp}'
			},
			{
				text: 'Choose **Connect**. A window opens on mcp-audit: sign in if asked, check the name, and choose **Allow access**.'
			},
			{ text: 'The mcp-audit tools now appear in Claude. The mobile apps use connectors added on the web.' }
		],
		notes: ['On Team and Enterprise plans, an organization Owner may need to add the connector first.']
	},
	{
		key: 'chatgpt',
		label: 'ChatGPT',
		needs: 'public',
		summary: 'ChatGPT with a custom MCP server. You sign in; no token.',
		unverified:
			"Not yet verified with ChatGPT. These steps follow OpenAI's documentation of November 2026; menu names may differ on your account.",
		steps: [
			{
				text: 'In ChatGPT, open **Plugins**, choose the plus button, then **Add custom MCP server**. On an older account: Settings, Connectors, Advanced, **Developer mode**, then create a connector.'
			},
			{
				text: 'Name it mcp-audit, enter the address below and choose **OAuth** as the authentication. Leave client ID and secret empty: ChatGPT registers itself.',
				code: '{mcp}'
			},
			{
				text: 'Accept the risk notice and create it. A window opens on mcp-audit: sign in if asked and choose **Allow access**.'
			},
			{ text: 'Install it, start a new chat and type @mcp-audit to use it.' }
		],
		notes: [
			'OpenAI limits who can add a custom MCP server. On Business, only admins and owners; on Enterprise and Edu, an admin grants **Create plugins with MCPs**; on personal plans, tools that change data may not be available.',
			'ChatGPT asks you to confirm each action that changes data.',
			"The audit skills are packaged for Claude. In ChatGPT, download a skill on Settings, Skills and paste its SKILL.md into a project's instructions.",
			'If the connection stops working after a while, connect again.'
		]
	},
	{
		key: 'claude-code',
		label: 'Claude Code',
		needs: 'token',
		summary: 'In the terminal, with an access token. Works on a private network or VPN.',
		steps: [
			{ text: TOKEN_STEP },
			{
				text: 'Add the server, with your token in place of mcpa_yourtoken.',
				code: 'claude mcp add --transport http mcp-audit {mcp} --header "Authorization: Bearer mcpa_yourtoken"'
			},
			{ text: 'Check it with the command below, or /mcp inside a session.', code: 'claude mcp list' }
		],
		notes: ['Add --scope user to make it available in all your projects.']
	},
	{
		key: 'claude-desktop',
		label: 'Claude Desktop, private network',
		needs: 'token',
		summary:
			'When mcp-audit is only on your LAN or VPN: a small bridge on your computer, with an access token. Needs Node.js.',
		steps: [
			{ text: TOKEN_STEP },
			{
				text: 'Add this to claude_desktop_config.json (macOS: ~/Library/Application Support/Claude, Windows: %APPDATA%\\Claude), with your token in place of mcpa_yourtoken.',
				code: '{desktop-config}'
			},
			{ text: 'Restart Claude Desktop.' }
		],
		notes: ['Make one token per place, so you can revoke one without the others.']
	}
];

/** The Claude Desktop bridge configuration; --allow-http only for a plain http address. */
export function desktopConfig(mcpUrl: string): string {
	const args = ['mcp-remote', mcpUrl, '--header', 'Authorization:${AUTH_HEADER}'];
	if (!/^https:/i.test(mcpUrl)) args.push('--allow-http');
	return JSON.stringify(
		{
			mcpServers: {
				'mcp-audit': { command: 'npx', args, env: { AUTH_HEADER: 'Bearer mcpa_yourtoken' } }
			}
		},
		null,
		2
	);
}

/** Fill {mcp} and {desktop-config} in a step's text or code. */
export function fill(text: string, mcpUrl: string): string {
	return text.replaceAll('{desktop-config}', desktopConfig(mcpUrl)).replaceAll('{mcp}', mcpUrl);
}

/**
 * What the window an assistant opens asks for (#93). An instance that signs in with passkeys never
 * mentions a password; a copy of the guide that belongs to no instance names every way.
 */
export function signInNote(method?: 'password' | 'passkey'): string {
	if (method === 'passkey')
		return 'When the window asks you to sign in: choose **Sign in with a passkey**, or **Email me a sign-in code** on a device that has no passkey yet. Then you come back to **Allow access**.';
	if (method === 'password')
		return 'When the window asks you to sign in: sign in the way you do in the app, with your email and password, a passkey, or a code by email. Then you come back to **Allow access**.';
	return 'When the window asks you to sign in: sign in the way you do in the app (a passkey, a code by email, or a password where the instance has them). Then you come back to **Allow access**.';
}

/** A custom connector is called from the assistant's servers: it needs https. */
export function connectorReady(mcpUrl: string): boolean {
	return /^https:\/\//i.test(mcpUrl.trim());
}

export const NOT_PUBLIC_NOTE =
	'Claude and ChatGPT connectors call mcp-audit from their own servers, so they need a public https address. This address is not https: use Claude Code or Claude Desktop with a token, or put the app on a public https address first.';

export const AFTER: { title: string; text: string; link?: { label: string; href: string } }[] = [
	{
		title: 'Check the connection',
		text: 'Ask: “List my engagements in mcp-audit and tell me what is missing next.” The assistant should name your engagements.'
	},
	{
		title: 'Load the audit skills',
		text: 'The seven audit skills tell your assistant how to run each step. Download them and add them to Claude under Settings, Capabilities, Skills, or pick one from the connector’s prompts.',
		link: { label: 'Settings, Skills', href: '/settings/skills' }
	},
	{
		title: 'Reuse what you already have',
		text: 'With your meeting tool connected to the same assistant, ask it to take the transcript of an interview and store it in mcp-audit for that event. It lands in Run, Inbox, ready to link to evidence.'
	},
	{
		title: 'What it can never do',
		text: 'Approve a finding, change the plan status or delete a file. Everything it writes is recorded as the assistant on your behalf, and judgement arrives as proposals. Disconnect it any time under Connected apps.',
		link: { label: 'Settings, Access tokens', href: '/settings/tokens' }
	}
];

/** Split text on **bold** marks: [{ text, bold }]. */
export function rich(text: string): { text: string; bold: boolean }[] {
	return text
		.split('**')
		.map((part, i) => ({ text: part, bold: i % 2 === 1 }))
		.filter((p) => p.text);
}

export type StepState = 'done' | 'current' | 'todo';

/** What the engagement's data says about one substep: done or not, and one fact (#115). */
export interface SubstepFact {
	done: boolean;
	fact: string;
	/** Where the work is now, when that is not the substep's usual screen (#193). */
	screen?: string;
}

export interface SubstepProgress {
	key: SubstepKey;
	number: string;
	title: string;
	screen: string;
	fact: string;
	done: boolean;
	state: StepState;
}

export interface StepProgress {
	key: GuideStep['key'];
	number: number;
	title: string;
	state: StepState;
	done: number;
	subs: SubstepProgress[];
}

export interface PathProgress {
	steps: StepProgress[];
	/** The first substep not done: where Continue goes. Null when all are done. */
	current: SubstepProgress | null;
	doneCount: number;
	total: number;
}

/**
 * The audit path's state (#115): the first substep not done is current, and its step is current. A
 * step is done when all its substeps are. Substeps are guidance, not gates: a later one can be done
 * before an earlier one.
 */
export function pathProgress(facts: Record<SubstepKey, SubstepFact>): PathProgress {
	let current: SubstepProgress | null = null;
	const steps = STEPS.map((step) => {
		const subs = step.subs.map((sub, i) => {
			const f = facts[sub.key];
			const p: SubstepProgress = {
				key: sub.key,
				number: `${step.number}.${i + 1}`,
				title: sub.title,
				screen: f.screen ?? sub.screen,
				fact: f.fact,
				done: f.done,
				state: f.done ? 'done' : current ? 'todo' : 'current'
			};
			if (p.state === 'current') current = p;
			return p;
		});
		const done = subs.filter((x) => x.done).length;
		const state: StepState =
			done === subs.length ? 'done' : subs.some((x) => x.state === 'current') ? 'current' : 'todo';
		return { key: step.key, number: step.number, title: step.title, state, done, subs };
	});
	const all = steps.flatMap((s) => s.subs);
	return { steps, current, doneCount: all.filter((x) => x.done).length, total: all.length };
}
