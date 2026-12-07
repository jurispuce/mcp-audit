import { engagementCost } from '#lib/domain/ai-usage.ts';
import { appDatabase } from '#lib/server/db.ts';
import type { PageServerLoad } from './$types';

/** What the in-app AI cost this engagement (#157), for everyone who can open it. */
export const load: PageServerLoad = ({ params }) => ({ cost: engagementCost(appDatabase(), params.e) });
