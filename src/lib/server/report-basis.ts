import type { RequestEvent } from '@sveltejs/kit';
import { isProposable, REPORT_BASIS_LABELS, reviewReportProposal } from '#lib/domain/engagements.ts';
import { ValidationError } from '#lib/domain/errors.ts';
import { appDatabase } from '#lib/server/db.ts';
import { formFailure, uiActor } from '#lib/server/http.ts';

/** Accept or reject what AI drafted for the report basis (#167, #230), on Home and on Conclusions. */
export const reportProposalAction = async ({ request, locals, params }: RequestEvent) => {
	const data = await request.formData();
	try {
		const which = String(data.get('which') ?? '');
		if (!isProposable(which)) throw new ValidationError('Nothing drafted to review.');
		const verdict = data.get('verdict') === 'accept' ? 'accept' : 'reject';
		reviewReportProposal(appDatabase(), uiActor(locals), String(params.e), which, verdict);
		return {
			success: `The drafted ${REPORT_BASIS_LABELS[which].toLowerCase()} was ${verdict === 'accept' ? 'accepted' : 'rejected'}.`,
			action: 'reportBasis'
		};
	} catch (e) {
		return formFailure(e, { action: 'reportBasis' });
	}
};
