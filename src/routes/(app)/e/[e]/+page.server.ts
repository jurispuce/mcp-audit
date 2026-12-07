import { usableModels } from '#lib/domain/ai-settings.ts';
import { engagementOverview } from '#lib/domain/overview.ts';
import {
	addScaleValue,
	DEFAULT_INDEPENDENCE,
	findingScaleOf,
	listMembers,
	moveScaleValue,
	REPORT_BASIS_FIELDS,
	reviewReportProposal,
	setReportBasis,
	updateEngagement,
	updateScaleValue
} from '#lib/domain/engagements.ts';
import { isAdmin } from '#lib/domain/users.ts';
import { appDatabase } from '#lib/server/db.ts';
import { formFailure, formValues, uiActor } from '#lib/server/http.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = ({ params, locals }) => {
	const app = appDatabase();
	const actor = uiActor(locals);
	return {
		overview: engagementOverview(app, params.e),
		models: usableModels(app),
		defaultIndependence: DEFAULT_INDEPENDENCE,
		// The finding scale (#164), all values; a lead auditor or an admin may change it.
		scale: findingScaleOf(app, params.e, { all: true }),
		canEditScale:
			isAdmin(app, actor) ||
			listMembers(app, params.e).some((m) => m.userId === actor.userId && m.role === 'lead_auditor')
	};
};

const FIELDS = ['name', 'start_date', 'end_date', 'working_language', 'report_language', 'description'];

const checked = (data: FormData, name: string) => data.get(name) === 'on';

export const actions: Actions = {
	scaleValue: async ({ request, locals, params }) => {
		const data = await request.formData();
		try {
			const v = updateScaleValue(
				appDatabase(),
				uiActor(locals),
				params.e,
				String(data.get('id')),
				Number(data.get('base_version')),
				{
					label: String(data.get('label') ?? ''),
					mark: String(data.get('mark') ?? '') || null,
					meaning: String(data.get('meaning') ?? '') || null,
					tone: String(data.get('tone') ?? 'neutral'),
					// Not verified's boxes are disabled, so they are not sent: it keeps them.
					...(data.has('na')
						? {}
						: { is_nonconformity: checked(data, 'is_nonconformity'), active: checked(data, 'active') })
				}
			);
			return { success: `${v.label} saved.`, action: 'scale' };
		} catch (e) {
			return formFailure(e, { action: 'scale' });
		}
	},
	scaleAdd: async ({ request, locals, params }) => {
		const data = await request.formData();
		try {
			const v = addScaleValue(appDatabase(), uiActor(locals), params.e, {
				label: String(data.get('label') ?? ''),
				mark: String(data.get('mark') ?? '') || null,
				meaning: String(data.get('meaning') ?? '') || null,
				is_nonconformity: checked(data, 'is_nonconformity')
			});
			return { success: `${v.label} added to the scale.`, action: 'scale' };
		} catch (e) {
			return formFailure(e, { action: 'scale' });
		}
	},
	scaleMove: async ({ request, locals, params, url }) => {
		const data = await request.formData();
		try {
			moveScaleValue(
				appDatabase(),
				uiActor(locals),
				params.e,
				String(data.get('id')),
				url.searchParams.get('direction') === 'up' ? 'up' : 'down'
			);
			return { success: 'Order saved.', action: 'scale' };
		} catch (e) {
			return formFailure(e, { action: 'scale' });
		}
	},
	// Accept or reject what AI drafted for the verdict or the conclusion (#167).
	reportProposal: async ({ request, locals, params }) => {
		const data = await request.formData();
		try {
			const which = data.get('which') === 'conclusion' ? 'conclusion' : 'verdict';
			const verdict = data.get('verdict') === 'accept' ? 'accept' : 'reject';
			reviewReportProposal(appDatabase(), uiActor(locals), params.e, which, verdict);
			return {
				success: `The drafted ${which} was ${verdict === 'accept' ? 'accepted' : 'rejected'}.`,
				action: 'reportBasis'
			};
		} catch (e) {
			return formFailure(e, { action: 'reportBasis' });
		}
	},
	// What the report states about the audit itself (#162).
	reportBasis: async ({ request, locals, params }) => {
		const data = await request.formData();
		try {
			setReportBasis(
				appDatabase(),
				uiActor(locals),
				params.e,
				Object.fromEntries(REPORT_BASIS_FIELDS.map((k) => [k, String(data.get(k) ?? '').trim() || null])),
				Number(data.get('base_version'))
			);
			return { success: 'Report basis saved.', action: 'reportBasis' };
		} catch (e) {
			return formFailure(e, { action: 'reportBasis' });
		}
	},
	details: async ({ request, locals, params }) => {
		const data = await request.formData();
		const values = formValues(data, FIELDS);
		try {
			updateEngagement(appDatabase(), uiActor(locals), params.e, Number(data.get('base_version')), {
				name: values.name,
				start_date: values.start_date,
				end_date: values.end_date || null,
				working_language: values.working_language,
				report_language: values.report_language,
				description: values.description || null,
				ai_allowed: data.get('ai_allowed') === 'on',
				...(data.has('llm_profile') ? { llm_profile: String(data.get('llm_profile')) || null } : {})
			});
			return { success: 'Engagement details saved.' };
		} catch (e) {
			return formFailure(e, {
				...values,
				ai_allowed: data.get('ai_allowed') === 'on',
				llm_profile: String(data.get('llm_profile') ?? '')
			});
		}
	}
};
