import type { IconName } from '#lib/components/icons.ts';

/** The five destinations inside an engagement, in audit order. They never change. */
export interface Destination {
	key: 'home' | 'setup' | 'plan' | 'run' | 'findings';
	label: string;
	icon: IconName;
	/** Path below /e/:e; '' is Home. */
	path: string;
	/** `also`: other paths that show the same tab as current (#206: the Matrix view of Conclusions). */
	tabs: { label: string; path: string; also?: string[] }[];
}

export const DESTINATIONS: Destination[] = [
	{ key: 'home', label: 'Home', icon: 'home', path: '', tabs: [] },
	{
		key: 'setup',
		label: 'Set-up',
		icon: 'setup',
		path: '/setup',
		tabs: [
			// In the order of the audit path (#115): documents first, risks last.
			{ label: 'Documents', path: '/setup/documents' },
			{ label: 'Requirements', path: '/setup/requirements' },
			{ label: 'Scopes', path: '/setup/scopes' },
			{ label: 'Auditee', path: '/setup/auditee' },
			{ label: 'Risks', path: '/setup/risks' },
			// Who audits and signs (#245): the reports name them as authors, team and sign-off.
			{ label: 'Audit team', path: '/setup/team' }
		]
	},
	{
		key: 'plan',
		label: 'Plan',
		icon: 'plan',
		path: '/plan',
		tabs: [
			{ label: 'Events', path: '/plan/events' },
			{ label: 'Coverage', path: '/plan/coverage' },
			{ label: 'Audit plan', path: '/plan/document' }
		]
	},
	{
		key: 'run',
		label: 'Run',
		icon: 'run',
		path: '/run',
		tabs: [
			{ label: 'Today', path: '/run/today' },
			{ label: 'All events', path: '/run/events' },
			{ label: 'Evidence', path: '/run/evidence' },
			{ label: 'Inbox', path: '/run/inbox' }
		]
	},
	{
		key: 'findings',
		label: 'Findings',
		icon: 'findings',
		path: '/findings',
		// Findings opens on Conclusions (#206); the Matrix is a view of it.
		tabs: [
			{ label: 'Conclusions', path: '/findings/conclusions', also: ['/findings/matrix'] },
			{ label: 'To approve', path: '/findings/to-approve' },
			{ label: 'Limitations', path: '/findings/limitations' },
			// The report part by part, as it will print (#249).
			{ label: 'Report', path: '/findings/report' },
			{ label: 'Action plan', path: '/findings/responses' }
		]
	}
];

/** Which destination a path inside an engagement belongs to. */
export function destinationFor(pathname: string, engagementId: string): Destination['key'] | null {
	const base = `/e/${engagementId}`;
	if (pathname === base || pathname === `${base}/`) return 'home';
	if (!pathname.startsWith(`${base}/`)) return null;
	const rest = pathname.slice(base.length);
	const hit = DESTINATIONS.find((d) => d.path && (rest === d.path || rest.startsWith(`${d.path}/`)));
	return hit?.key ?? null;
}

/** Same destination in another engagement: switching engagement keeps where you are. */
export function samePlaceIn(pathname: string, fromId: string, toId: string): string {
	const key = destinationFor(pathname, fromId);
	const dest = DESTINATIONS.find((d) => d.key === key);
	return `/e/${toId}${dest?.path ?? ''}`;
}
