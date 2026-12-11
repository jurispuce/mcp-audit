import {
	addMember,
	canManageTeam,
	listMembers,
	removeMember,
	setMemberRole
} from '#lib/domain/engagements.ts';
import { isEngagementRole, type EngagementRole } from '#lib/domain/roles.ts';
import { listUsers } from '#lib/domain/users.ts';
import { appDatabase } from '#lib/server/db.ts';
import { formFailure, uiActor } from '#lib/server/http.ts';
import { ValidationError } from '#lib/domain/errors.ts';
import type { Actions, PageServerLoad } from './$types';

/** The audit team (#245): who the reports name as authors, team and sign-off. */
export const load: PageServerLoad = ({ params, locals }) => {
	const app = appDatabase();
	const members = listMembers(app, params.e);
	const users = listUsers(app);
	return {
		members: members.map((m) => ({ ...m, email: users.find((u) => u.id === m.userId)?.email ?? '' })),
		// Active users not on the team yet, to add.
		candidates: users
			.filter((u) => u.active && !members.some((m) => m.userId === u.id))
			.map((u) => ({ id: u.id, name: u.name, email: u.email })),
		canManage: canManageTeam(app, uiActor(locals), params.e)
	};
};

const roleOf = (v: FormDataEntryValue | null): EngagementRole => {
	if (!isEngagementRole(v)) throw new ValidationError('Choose lead auditor, auditor or reviewer.');
	return v;
};

export const actions: Actions = {
	add: async ({ request, locals, params }) => {
		const data = await request.formData();
		try {
			const m = addMember(
				appDatabase(),
				uiActor(locals),
				params.e,
				String(data.get('user') ?? ''),
				roleOf(data.get('role'))
			);
			return { success: `${m.name} is on the team.` };
		} catch (e) {
			return formFailure(e);
		}
	},
	role: async ({ request, locals, params }) => {
		const data = await request.formData();
		try {
			const m = setMemberRole(
				appDatabase(),
				uiActor(locals),
				params.e,
				String(data.get('member')),
				roleOf(data.get('role'))
			);
			return {
				success:
					m.role === 'lead_auditor'
						? `${m.name} is now the lead auditor; the previous lead is an auditor.`
						: `${m.name}'s role changed.`
			};
		} catch (e) {
			return formFailure(e);
		}
	},
	remove: async ({ request, locals, params }) => {
		const data = await request.formData();
		try {
			removeMember(appDatabase(), uiActor(locals), params.e, String(data.get('member')));
			return { success: 'Removed from the team. Reports issued from now on leave them out.' };
		} catch (e) {
			return formFailure(e);
		}
	}
};
