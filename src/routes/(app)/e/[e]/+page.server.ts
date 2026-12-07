import { usableModels } from '#lib/domain/ai-settings.ts';
import { engagementOverview } from '#lib/domain/overview.ts';
import {
	DEFAULT_INDEPENDENCE,
	REPORT_BASIS_FIELDS,
	setReportBasis,
	updateEngagement
} from '#lib/domain/engagements.ts';
import { appDatabase } from '#lib/server/db.ts';
import { formFailure, formValues, uiActor } from '#lib/server/http.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = ({ params }) => ({
	overview: engagementOverview(appDatabase(), params.e),
	models: usableModels(appDatabase()),
	defaultIndependence: DEFAULT_INDEPENDENCE
});

const FIELDS = ['name', 'start_date', 'end_date', 'working_language', 'report_language', 'description'];

export const actions: Actions = {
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
