import { sql } from 'drizzle-orm';
import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

/** Instance-wide settings stored as key and JSON value. Not audit data, so not versioned. */
export const appSetting = sqliteTable('app_setting', {
	key: text('key').primaryKey(),
	value: text('value', { mode: 'json' }).notNull(),
	updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
		.notNull()
		.default(sql`(unixepoch('subsec') * 1000)`)
});

/**
 * Columns every versioned entity carries. Entity tables are written only by the domain write
 * function (src/lib/domain/write.ts), which also appends a full snapshot to `revision`.
 */
export const entityColumns = () => ({
	id: text('id').primaryKey(),
	currentVersion: integer('current_version').notNull(),
	createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
	createdBy: text('created_by').notNull(),
	updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
	updatedBy: text('updated_by').notNull(),
	deleted: integer('deleted', { mode: 'boolean' }).notNull().default(false)
});

/** Append-only history of every entity. One row per version; never updated or deleted. */
export const revision = sqliteTable(
	'revision',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		entityType: text('entity_type').notNull(),
		entityId: text('entity_id').notNull(),
		version: integer('version').notNull(),
		snapshot: text('snapshot', { mode: 'json' }).notNull(),
		authorUser: text('author_user').notNull(),
		authorAgent: text('author_agent'),
		channel: text('channel', { enum: ['ui', 'mcp', 'ai'] }).notNull(),
		note: text('note'),
		revertedFrom: integer('reverted_from'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull()
	},
	(t) => [
		uniqueIndex('revision_entity_version').on(t.entityType, t.entityId, t.version),
		index('revision_author').on(t.authorUser)
	]
);

/** Auditors who use the app. A versioned entity; credentials are kept apart so snapshots never hold them. */
export const user = sqliteTable(
	'user',
	{
		...entityColumns(),
		name: text('name').notNull(),
		email: text('email').notNull(),
		role: text('role', { enum: ['admin', 'auditor'] }).notNull(),
		active: integer('active', { mode: 'boolean' }).notNull().default(true),
		/** The first-time welcome was dismissed (#84); set by the person themselves. */
		welcomed: integer('welcomed', { mode: 'boolean' }).notNull().default(false),
		/**
		 * How many passkeys the person has (#87). The passkeys themselves are credentials and live
		 * outside the snapshots; this count is what puts "Passkey added" in the person's history.
		 */
		passkeys: integer('passkeys').notNull().default(0),
		/**
		 * Invited by email and not joined yet (#90). Such a person cannot sign in any other way; with
		 * `active` off, the invitation was withdrawn.
		 */
		invited: integer('invited', { mode: 'boolean' }).notNull().default(false)
	},
	(t) => [uniqueIndex('user_email').on(t.email)]
);

/** Password hash per user. Not versioned and never copied into revisions. */
export const userCredential = sqliteTable('user_credential', {
	userId: text('user_id')
		.primaryKey()
		.references(() => user.id),
	passwordHash: text('password_hash').notNull(),
	mustChangePassword: integer('must_change_password', { mode: 'boolean' }).notNull().default(false),
	updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull()
});

/** Browser sessions. The id is the SHA-256 of the cookie value; the cookie value is never stored. */
export const session = sqliteTable(
	'session',
	{
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		lastSeenAt: integer('last_seen_at', { mode: 'timestamp_ms' }).notNull(),
		/**
		 * When the person last proved who they are in this session after signing in (#93): a passkey
		 * asked for again. Empty means the sign-in itself (`createdAt`) is the last proof.
		 */
		verifiedAt: integer('verified_at', { mode: 'timestamp_ms' })
	},
	(t) => [index('session_user').on(t.userId)]
);

/** Personal access tokens that identify a user to the MCP endpoint. Stored as SHA-256 only. */
export const personalToken = sqliteTable(
	'personal_token',
	{
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id),
		name: text('name').notNull(),
		tokenHash: text('token_hash').notNull(),
		prefix: text('prefix').notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
		lastUsedAt: integer('last_used_at', { mode: 'timestamp_ms' }),
		revokedAt: integer('revoked_at', { mode: 'timestamp_ms' })
	},
	(t) => [uniqueIndex('personal_token_hash').on(t.tokenHash), index('personal_token_user').on(t.userId)]
);

/** Append-only discussion on any entity. Comments are never edited or deleted (enforced by triggers). */
export const comment = sqliteTable(
	'comment',
	{
		id: text('id').primaryKey(),
		entityType: text('entity_type').notNull(),
		entityId: text('entity_id').notNull(),
		body: text('body').notNull(),
		authorUser: text('author_user')
			.notNull()
			.references(() => user.id),
		authorAgent: text('author_agent'),
		channel: text('channel', { enum: ['ui', 'mcp', 'ai'] }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull()
	},
	(t) => [index('comment_entity').on(t.entityType, t.entityId, t.createdAt)]
);

// ---- Library: shared across engagements -------------------------------------------------------

/** A law, standard or internal document whose requirements are audited against. */
export const source = sqliteTable(
	'source',
	{
		...entityColumns(),
		/** Short stable key, for example "nis2". Import matches on it. */
		code: text('code').notNull(),
		type: text('type', { enum: ['law', 'standard', 'internal'] }).notNull(),
		title: text('title').notNull(),
		edition: text('edition'),
		language: text('language').notNull(),
		licenceNote: text('licence_note'),
		/** Set for internal sources: the auditee that owns it (table arrives in #35). */
		auditeeId: text('auditee_id'),
		/** Set when the source is an uploaded document (table arrives in #41). */
		artifactId: text('artifact_id'),
		/** Internal sources: the engagement they were extracted in (carry-over decides reuse). */
		engagementId: text('engagement_id'),
		/** The library document a shared source was imported from (#72). */
		documentId: text('document_id'),
		/**
		 * Whom the source addresses (#108): JSON `[{ key, label, description }]` in the document's order,
		 * for example essential and important entities. Null when not determined.
		 */
		roles: text('roles'),
		/** A source AI created waits as proposed until a person publishes it (#69). */
		status: text('status', { enum: ['proposed', 'active'] })
			.notNull()
			.default('active')
	},
	(t) => [uniqueIndex('source_code').on(t.code)]
);

export const requirement = sqliteTable(
	'requirement',
	{
		...entityColumns(),
		sourceId: text('source_id')
			.notNull()
			.references(() => source.id),
		refCode: text('ref_code').notNull(),
		title: text('title').notNull(),
		text: text('text'),
		language: text('language').notNull(),
		/** The requirement this one is a translation of (same requirement, another language). */
		translationOf: text('translation_of'),
		locator: text('locator'),
		parentId: text('parent_id'),
		origin: text('origin', { enum: ['external', 'internal'] }).notNull(),
		status: text('status', { enum: ['proposed', 'confirmed'] }).notNull(),
		/**
		 * The original passage, in the original language. Internal requirements: a short quote. Library
		 * requirements (#108): the source text beside a self-contained `text`; null when `text` is the
		 * original wording.
		 */
		quote: text('quote'),
		/** Keys of the source's roles this requirement applies to (#108), as JSON; null means all of them. */
		roles: text('roles'),
		/** Order among siblings, as in the source. */
		position: integer('position').notNull().default(0),
		/** False for a heading that structures the source but is not audited itself (#243). */
		auditable: integer('auditable', { mode: 'boolean' }).notNull().default(true),
		/**
		 * Internal requirements, after a new version of their document (#76): `unchanged` when the quote
		 * was found in the new text, `needs_review` when it was not. Cleared when the auditor keeps it.
		 */
		recheck: text('recheck', { enum: ['unchanged', 'needs_review'] }),
		/** For `needs_review`: the passage of the new text closest to the old quote. */
		recheckPassage: text('recheck_passage'),
		/**
		 * For `needs_review`: what AI proposes after comparing with the new version (`update`, with the
		 * proposed wording in the row, or `remove`), until the auditor accepts or rejects it.
		 */
		recheckProposal: text('recheck_proposal', { enum: ['update', 'remove'] }),
		/** Why AI proposes it, citing the new version. */
		recheckReason: text('recheck_reason')
	},
	(t) => [
		uniqueIndex('requirement_source_ref').on(t.sourceId, t.refCode),
		index('requirement_parent').on(t.parentId),
		index('requirement_translation').on(t.translationOf)
	]
);

/** Directional typed link between two requirements, within or across sources. Versioned like any item. */
export const requirementLink = sqliteTable(
	'requirement_link',
	{
		...entityColumns(),
		fromId: text('from_id')
			.notNull()
			.references(() => requirement.id),
		toId: text('to_id')
			.notNull()
			.references(() => requirement.id),
		type: text('type', { enum: ['details', 'explains', 'implements', 'equivalent', 'conflicts'] }).notNull(),
		/** Only for implements: full or partial. */
		coverage: text('coverage', { enum: ['full', 'partial'] }),
		/** Why the link holds; AI gives one for every link it proposes. */
		note: text('note'),
		/** A link AI made waits as proposed until a person confirms it (#69). */
		status: text('status', { enum: ['proposed', 'confirmed'] })
			.notNull()
			.default('confirmed')
	},
	(t) => [index('requirement_link_from').on(t.fromId), index('requirement_link_to').on(t.toId)]
);

/** The auditor's "how to audit this". One per requirement, versioned separately from its text. */
export const guidance = sqliteTable(
	'guidance',
	{
		...entityColumns(),
		requirementId: text('requirement_id')
			.notNull()
			.references(() => requirement.id),
		body: text('body').notNull()
	},
	(t) => [uniqueIndex('guidance_requirement').on(t.requirementId)]
);

/** What evidence must show. engagement_id empty means a general criterion. */
export const criterion = sqliteTable(
	'criterion',
	{
		...entityColumns(),
		requirementId: text('requirement_id')
			.notNull()
			.references(() => requirement.id),
		engagementId: text('engagement_id'),
		text: text('text').notNull(),
		/** JSON array of strings. */
		expectedEvidence: text('expected_evidence', { mode: 'json' }).$type<string[]>().notNull().default([]),
		position: integer('position').notNull().default(0)
	},
	(t) => [index('criterion_requirement').on(t.requirementId)]
);

// ---- Engagement set-up --------------------------------------------------------------------------

/** The client. Owns its people and internal sources; the boundary no data crosses. */
export const auditee = sqliteTable('auditee', {
	...entityColumns(),
	name: text('name').notNull(),
	description: text('description')
});

export const engagement = sqliteTable(
	'engagement',
	{
		...entityColumns(),
		name: text('name').notNull(),
		auditeeId: text('auditee_id')
			.notNull()
			.references(() => auditee.id),
		startDate: text('start_date').notNull(),
		endDate: text('end_date'),
		description: text('description'),
		status: text('status', { enum: ['active', 'closed'] }).notNull(),
		scopeMode: text('scope_mode', { enum: ['single', 'multiple'] }).notNull(),
		findingScaleId: text('finding_scale_id'),
		workingLanguage: text('working_language').notNull(),
		reportLanguage: text('report_language').notNull(),
		carryOverInternal: integer('carry_over_internal', { mode: 'boolean' }).notNull().default(false),
		aiAllowed: integer('ai_allowed', { mode: 'boolean' }).notNull().default(true),
		llmProfile: text('llm_profile'),
		planStatus: text('plan_status', { enum: ['draft', 'sent', 'agreed'] }).notNull(),
		planStatusAt: integer('plan_status_at', { mode: 'timestamp_ms' }),
		/** JSON: fieldwork days, hours, target meetings and exceptions for drafting the plan (#79). */
		planInputs: text('plan_inputs'),
		/**
		 * JSON (#162): what the report states about the audit itself: objective, exclusions, independence,
		 * method and sampling, distribution and classification.
		 */
		reportBasis: text('report_basis')
	},
	(t) => [index('engagement_auditee').on(t.auditeeId)]
);

export const engagementMember = sqliteTable(
	'engagement_member',
	{
		...entityColumns(),
		engagementId: text('engagement_id')
			.notNull()
			.references(() => engagement.id),
		userId: text('user_id')
			.notNull()
			.references(() => user.id),
		role: text('role', { enum: ['lead_auditor', 'auditor', 'reviewer'] }).notNull()
	},
	(t) => [index('engagement_member_engagement').on(t.engagementId)]
);

export const scope = sqliteTable(
	'scope',
	{
		...entityColumns(),
		engagementId: text('engagement_id')
			.notNull()
			.references(() => engagement.id),
		name: text('name').notNull(),
		description: text('description'),
		position: integer('position').notNull().default(0)
	},
	(t) => [index('scope_engagement').on(t.engagementId)]
);

/** Each engagement has its own copy of a finding scale, so editing it never changes another audit. */
export const findingScale = sqliteTable('finding_scale', {
	...entityColumns(),
	engagementId: text('engagement_id').references(() => engagement.id),
	name: text('name').notNull()
});

export const findingValue = sqliteTable(
	'finding_value',
	{
		...entityColumns(),
		findingScaleId: text('finding_scale_id')
			.notNull()
			.references(() => findingScale.id),
		code: text('code').notNull(),
		label: text('label').notNull(),
		position: integer('position').notNull(),
		tone: text('tone', { enum: ['neutral', 'ok', 'info', 'warn', 'danger'] }).notNull(),
		isNonconformity: integer('is_nonconformity', { mode: 'boolean' }).notNull().default(false),
		/** How the report marks it (#164): C, OFI, O, MiN, MaN, NV. */
		mark: text('mark'),
		/** What the value means, printed with the grading scale before the findings (#164). */
		meaning: text('meaning'),
		/** Offered for this engagement (#164). A value a finding uses stays on. */
		active: integer('active').notNull().default(1)
	},
	(t) => [index('finding_value_scale').on(t.findingScaleId)]
);

/** A role at the auditee. The role is what matters; name, email and unit are optional. */
export const person = sqliteTable(
	'person',
	{
		...entityColumns(),
		auditeeId: text('auditee_id')
			.notNull()
			.references(() => auditee.id),
		role: text('role').notNull(),
		name: text('name'),
		email: text('email'),
		unit: text('unit'),
		/** JSON array of strings. */
		responsibilities: text('responsibilities', { mode: 'json' }).$type<string[]>().notNull().default([]),
		sourceDocument: text('source_document'),
		sourceSection: text('source_section'),
		status: text('status', { enum: ['proposed', 'confirmed'] }).notNull()
	},
	(t) => [index('person_auditee').on(t.auditeeId)]
);

/** The requirement selection: which library requirement, pinned at which version, handled how. */
export const engagementRequirement = sqliteTable(
	'engagement_requirement',
	{
		...entityColumns(),
		engagementId: text('engagement_id')
			.notNull()
			.references(() => engagement.id),
		requirementId: text('requirement_id')
			.notNull()
			.references(() => requirement.id),
		pinnedVersion: integer('pinned_version').notNull(),
		scopeHandling: text('scope_handling', { enum: ['common', 'per_scope'] }).notNull(),
		criticality: text('criticality', { enum: ['high', 'medium', 'low'] }),
		/** The auditor kept this requirement in scope although the Statement of Applicability excludes it (#81). */
		soaDecision: text('soa_decision', { enum: ['keep'] }),
		soaNote: text('soa_note')
	},
	(t) => [index('engagement_requirement_engagement').on(t.engagementId)]
);

/** One requirement in one scope (scope empty when common): what a finding attaches to. Generated. */
export const assessmentUnit = sqliteTable(
	'assessment_unit',
	{
		...entityColumns(),
		engagementId: text('engagement_id')
			.notNull()
			.references(() => engagement.id),
		engagementRequirementId: text('engagement_requirement_id')
			.notNull()
			.references(() => engagementRequirement.id),
		scopeId: text('scope_id'),
		/** Excluded from the audit scope, with the reason the report prints (#201); null while in scope. */
		excludedReason: text('excluded_reason'),
		/** An exclusion AI proposed, waiting for a person (#201). */
		proposedExclusionReason: text('proposed_exclusion_reason')
	},
	(t) => [index('assessment_unit_engagement').on(t.engagementId)]
);

export const risk = sqliteTable(
	'risk',
	{
		...entityColumns(),
		engagementId: text('engagement_id')
			.notNull()
			.references(() => engagement.id),
		title: text('title').notNull(),
		description: text('description'),
		origin: text('origin', { enum: ['auditee_register', 'auditor', 'research'] }).notNull(),
		level: text('level', { enum: ['high', 'medium', 'low'] }).notNull(),
		/** JSON array of library requirement ids. */
		requirementIds: text('requirement_ids', { mode: 'json' }).$type<string[]>().notNull().default([]),
		/** JSON array of scope ids; empty means all scopes. */
		scopeIds: text('scope_ids', { mode: 'json' }).$type<string[]>().notNull().default([]),
		/** 1 while a risk AI wrote waits for a person to accept it (#78). Proposed risks set no criticality. */
		proposed: integer('proposed').notNull().default(0)
	},
	(t) => [index('risk_engagement').on(t.engagementId)]
);

/**
 * The auditee's answer to one non-conformity (#166), from the corrective action plan they filled in or
 * recorded by the auditor. One per finding; AI writes (read from an uploaded plan) stay proposed.
 */
export const capResponse = sqliteTable(
	'cap_response',
	{
		...entityColumns(),
		engagementId: text('engagement_id')
			.notNull()
			.references(() => engagement.id),
		findingId: text('finding_id')
			.notNull()
			.references(() => finding.id),
		decision: text('decision', { enum: ['accepted', 'disputed'] }).notNull(),
		disputeReason: text('dispute_reason'),
		correction: text('correction'),
		rootCause: text('root_cause'),
		action: text('action'),
		owner: text('owner'),
		dueDate: text('due_date'),
		receivedOn: text('received_on'),
		/** The filled-in plan it came from, when there is one. */
		sourceArtifactId: text('source_artifact_id'),
		/** For a disputed finding: whether the grade stands (upheld) or was changed, and why. */
		disputeOutcome: text('dispute_outcome', { enum: ['upheld', 'changed'] }),
		disputeNote: text('dispute_note'),
		proposed: integer('proposed').notNull().default(0)
	},
	(t) => [index('cap_response_engagement').on(t.engagementId), index('cap_response_finding').on(t.findingId)]
);

/**
 * A version of the findings report as issued (#166): 1.0 with the action plan to fill in, 1.1 after the
 * auditee's answers, and so on. Each keeps its document and what changed; issuing is a person's act.
 */
export const reportVersion = sqliteTable(
	'report_version',
	{
		...entityColumns(),
		engagementId: text('engagement_id')
			.notNull()
			.references(() => engagement.id),
		label: text('label').notNull(),
		change: text('change').notNull(),
		artifactId: text('artifact_id'),
		issuedOn: text('issued_on').notNull(),
		/** Why it was issued although a check before sending failed; a lead auditor's call. */
		overrideReason: text('override_reason')
	},
	(t) => [uniqueIndex('report_version_label').on(t.engagementId, t.label)]
);

/**
 * A limitation of the audit (#162): what could not be verified, and why. Numbered L-1, L-2, … per
 * engagement, never reused. Every Not verified finding names at least one. AI writes stay proposed.
 */
export const limitation = sqliteTable(
	'limitation',
	{
		...entityColumns(),
		engagementId: text('engagement_id')
			.notNull()
			.references(() => engagement.id),
		refCode: text('ref_code').notNull(),
		text: text('text').notNull(),
		reason: text('reason'),
		proposed: integer('proposed').notNull().default(0)
	},
	(t) => [index('limitation_engagement').on(t.engagementId)]
);

/** Raw material: a document, photo or transcript. Files are immutable; only this metadata is versioned. */
export const artifact = sqliteTable(
	'artifact',
	{
		...entityColumns(),
		engagementId: text('engagement_id')
			.notNull()
			.references(() => engagement.id),
		kind: text('kind'),
		fileHash: text('file_hash'),
		filename: text('filename'),
		mimeType: text('mime_type'),
		size: integer('size'),
		title: text('title'),
		versionLabel: text('version_label'),
		approvalDate: text('approval_date'),
		language: text('language'),
		origin: text('origin', { enum: ['upload', 'mcp', 'mention', 'generated'] }).notNull(),
		state: text('state', { enum: ['received', 'mentioned'] }).notNull(),
		receivedFrom: text('received_from'),
		receivedAt: integer('received_at', { mode: 'timestamp_ms' }),
		eventId: text('event_id'),
		textStatus: text('text_status', { enum: ['none', 'extracted', 'failed', 'unsupported'] }).notNull(),
		/** The earlier version of the same document that this one replaces (#76). */
		supersedesId: text('supersedes_id'),
		/** A kind AI recognised and nobody has confirmed yet (#115); kind stays as it was until then. */
		proposedKind: text('proposed_kind'),
		/** What AI noted in the document (#115), as JSON: external rules it refers to and sites it names. */
		recognition: text('recognition'),
		/**
		 * What an image shows, written by AI or a person (#119), with a header naming who. Versioned; it is
		 * also the image's searchable text.
		 */
		description: text('description'),
		/**
		 * The evidence register ID (#163): DOC-n for a document, SYS-n for a system record, export or
		 * screenshot. Given at creation per engagement and never reused; reports cite evidence by it.
		 */
		registerCode: text('register_code'),
		/** 1 when the report says it was received after fieldwork, with its received date (#206): the auditor's choice. */
		reportLate: integer('report_late').notNull().default(0)
	},
	(t) => [
		index('artifact_engagement').on(t.engagementId),
		uniqueIndex('artifact_register_code').on(t.engagementId, t.registerCode),
		index('artifact_hash').on(t.fileHash),
		index('artifact_supersedes').on(t.supersedesId)
	]
);

/** Text extracted from an artifact's file, with page breaks. Derived from an immutable file, so not versioned. */
export const artifactText = sqliteTable('artifact_text', {
	artifactId: text('artifact_id')
		.primaryKey()
		.references(() => artifact.id),
	text: text('text').notNull(),
	/** JSON array of page start offsets into text (one entry for unpaged files). */
	pageStarts: text('page_starts', { mode: 'json' }).$type<number[]>().notNull(),
	extractedAt: integer('extracted_at', { mode: 'timestamp_ms' }).notNull()
});

/** A planned audit event: interview, walkthrough, document review, technical test or site visit. */
export const event = sqliteTable(
	'event',
	{
		...entityColumns(),
		engagementId: text('engagement_id')
			.notNull()
			.references(() => engagement.id),
		title: text('title').notNull(),
		format: text('format', {
			enum: ['interview', 'walkthrough', 'document_review', 'technical_test', 'site_visit', 'other']
		}).notNull(),
		/** ISO date; empty while not scheduled. */
		date: text('date'),
		/** HH:MM, local to the engagement. */
		startTime: text('start_time'),
		durationMin: integer('duration_min').notNull().default(60),
		/** JSON array of person ids (auditee roles). */
		participantIds: text('participant_ids', { mode: 'json' }).$type<string[]>().notNull().default([]),
		/** Free text for participants that are not recorded roles, for example "To be agreed". */
		participantsNote: text('participants_note'),
		/** JSON array of selected requirement ids the event validates. */
		requirementIds: text('requirement_ids', { mode: 'json' }).$type<string[]>().notNull().default([]),
		status: text('status', { enum: ['planned', 'held'] })
			.notNull()
			.default('planned'),
		/** 1 while an AI draft waits for a person to accept it. It stays editable. */
		proposed: integer('proposed').notNull().default(0),
		location: text('location'),
		/** The evidence register ID (#163): ITV-n for an interview, OBV-n for a site visit or walkthrough, SYS-n for a technical test. */
		registerCode: text('register_code'),
		/**
		 * 1 for the engagement's Post-audit review (#206): the event that holds the auditor's own notes and the
		 * evidence received after fieldwork. It stays out of the audit plan, the schedule and coverage.
		 */
		postAudit: integer('post_audit').notNull().default(0)
	},
	(t) => [
		index('event_engagement').on(t.engagementId),
		uniqueIndex('event_register_code').on(t.engagementId, t.registerCode)
	]
);

/** Planned evidence: what the auditor expects to see at an event. */
export const evidenceItem = sqliteTable(
	'evidence_item',
	{
		...entityColumns(),
		engagementId: text('engagement_id')
			.notNull()
			.references(() => engagement.id),
		eventId: text('event_id')
			.notNull()
			.references(() => event.id),
		text: text('text').notNull(),
		kind: text('kind', { enum: ['rule', 'record', 'observation', 'testimony', 'technical'] }).notNull(),
		criticality: text('criticality', { enum: ['high', 'medium', 'low'] }).notNull(),
		/** JSON array of selected requirement ids. */
		requirementIds: text('requirement_ids', { mode: 'json' }).$type<string[]>().notNull().default([]),
		/** Internal requirements of the auditee this item tests (#117), as a JSON array of ids. */
		internalIds: text('internal_ids', { mode: 'json' }).$type<string[]>().notNull().default([]),
		/** Empty means all scopes. */
		scopeId: text('scope_id'),
		status: text('status', { enum: ['planned', 'received', 'partial', 'promised', 'missing'] })
			.notNull()
			.default('planned'),
		promisedBy: text('promised_by'),
		promisedDue: text('promised_due'),
		proposed: integer('proposed').notNull().default(0),
		position: integer('position').notNull().default(0),
		/**
		 * AI's proposal to reword the item or drop it as not needed (#121), as JSON with the explanation.
		 * It waits for a person to accept or reject it; the item itself stays as it is until then.
		 */
		rewriteProposal: text('rewrite_proposal'),
		/** Why it will not be provided (#193), when its status says so. */
		closedReason: text('closed_reason'),
		/** EV-n (#122): short identifier, unique in the engagement and never reused, to mention in notes. */
		refCode: text('ref_code')
	},
	(t) => [
		index('evidence_item_engagement').on(t.engagementId),
		index('evidence_item_event').on(t.eventId),
		uniqueIndex('evidence_item_ref').on(t.engagementId, t.refCode)
	]
);

/** An auditor note taken during an event: a plain note, a promise or a suspected issue, with mentions. */
export const note = sqliteTable(
	'note',
	{
		...entityColumns(),
		engagementId: text('engagement_id')
			.notNull()
			.references(() => engagement.id),
		eventId: text('event_id')
			.notNull()
			.references(() => event.id),
		type: text('type', { enum: ['note', 'promise', 'issue'] }).notNull(),
		text: text('text').notNull(),
		/** JSON array of {type, id, label}: requirement, internal_requirement, artifact, person, evidence_item. */
		mentions: text('mentions', { mode: 'json' })
			.$type<{ type: string; id: string; label: string }[]>()
			.notNull()
			.default([]),
		/** When the note was taken (ms); offsets on the event screen count from the event's first note. */
		at: integer('at').notNull(),
		/**
		 * How a person closed it (#127): a suspected issue as false_positive, a promise as fulfilled or
		 * withdrawn. Empty while open. The reason and who decided stay with it.
		 */
		resolution: text('resolution', { enum: ['false_positive', 'fulfilled', 'withdrawn'] }),
		resolutionReason: text('resolution_reason'),
		resolvedBy: text('resolved_by')
	},
	(t) => [index('note_event').on(t.eventId), index('note_engagement').on(t.engagementId)]
);

/** An artifact cited as planned evidence, with where in it and how well it supports the evidence. */
export const evidenceLink = sqliteTable(
	'evidence_link',
	{
		...entityColumns(),
		engagementId: text('engagement_id')
			.notNull()
			.references(() => engagement.id),
		artifactId: text('artifact_id')
			.notNull()
			.references(() => artifact.id),
		evidenceItemId: text('evidence_item_id')
			.notNull()
			.references(() => evidenceItem.id),
		locator: text('locator'),
		excerpt: text('excerpt'),
		sufficiency: text('sufficiency', { enum: ['supports', 'partial', 'contradicts'] }).notNull(),
		status: text('status', { enum: ['proposed', 'confirmed'] }).notNull()
	},
	(t) => [
		index('evidence_link_artifact').on(t.artifactId),
		index('evidence_link_item').on(t.evidenceItemId),
		index('evidence_link_engagement').on(t.engagementId)
	]
);

/** One finding per assessment unit. Approved, it is a conclusion and locked until reopened. */
export const finding = sqliteTable(
	'finding',
	{
		...entityColumns(),
		engagementId: text('engagement_id')
			.notNull()
			.references(() => engagement.id),
		assessmentUnitId: text('assessment_unit_id')
			.notNull()
			.references(() => assessmentUnit.id),
		findingValueId: text('finding_value_id').references(() => findingValue.id),
		rationale: text('rationale'),
		/** JSON array of evidence item ids the finding relies on. */
		evidenceItemIds: text('evidence_item_ids', { mode: 'json' }).$type<string[]>().notNull().default([]),
		/** JSON array of limitation ids (#162): why a Not verified finding could not be verified. */
		limitationIds: text('limitation_ids', { mode: 'json' }).$type<string[]>().notNull().default([]),
		/** F-01, F-02, … per engagement (#163), given at creation and never reused. */
		refCode: text('ref_code'),
		/** The fact found, verifiable by someone else (#163). */
		statement: text('statement'),
		/** Advice, kept apart from the fact (#163). Optional. */
		recommendation: text('recommendation'),
		/** How soon to act (#163): a second scale beside the grade. */
		priority: text('priority', { enum: ['high', 'medium', 'low'] }),
		confidence: text('confidence', { enum: ['high', 'medium', 'low'] }),
		status: text('status', { enum: ['proposed', 'draft', 'approved'] }).notNull(),
		approvedBy: text('approved_by'),
		approvedAt: integer('approved_at'),
		/** The finding's own version at approval. */
		approvedVersion: integer('approved_version'),
		/** What AI drafted for an empty statement (#194), waiting for a person to accept it. */
		proposedStatement: text('proposed_statement'),
		/** With a proposed statement for one that gives advice (#236): the recommendation the advice moves to. */
		proposedRecommendation: text('proposed_recommendation'),
		/** The limitations AI proposed for a Not verified finding that names none (#194). */
		proposedLimitationIds: text('proposed_limitation_ids', { mode: 'json' }).$type<string[]>(),
		/**
		 * AI's redraft of an approved finding from evidence added after it (#206), as JSON: the grade, rationale,
		 * statement, evidence and limitations it proposes. The approved finding stays as it is until a person
		 * accepts it.
		 */
		proposedRevision: text('proposed_revision')
	},
	(t) => [
		index('finding_engagement').on(t.engagementId),
		index('finding_unit').on(t.assessmentUnitId),
		uniqueIndex('finding_ref_code').on(t.engagementId, t.refCode)
	]
);

/** The file of a law or standard kept with the library, to import requirements from (#72). Shared: no client data. */
/**
 * One line of the auditee's Statement of Applicability (ISO/IEC 27001, 27701; #81): whether a control
 * applies, why, and how far it is implemented, as the document says.
 */
export const soaEntry = sqliteTable(
	'soa_entry',
	{
		...entityColumns(),
		engagementId: text('engagement_id')
			.notNull()
			.references(() => engagement.id),
		artifactId: text('artifact_id').notNull(),
		requirementId: text('requirement_id').notNull(),
		applicable: integer('applicable').notNull(),
		justification: text('justification'),
		implementation: text('implementation'),
		locator: text('locator')
	},
	(t) => [index('soa_entry_engagement').on(t.engagementId, t.requirementId)]
);

/**
 * A skill edited in the app (#80). Defaults live in `skills/<name>/` (SKILL.md for the auditor's own
 * Claude with the connector, APP.md for the in-app AI); a row exists only once someone edits one.
 * Deleting the row (reset) brings the default back; history stays.
 */
export const skillOverride = sqliteTable(
	'skill_override',
	{
		...entityColumns(),
		skillSet: text('skill_set', { enum: ['app', 'connector'] }).notNull(),
		name: text('name').notNull(),
		body: text('body').notNull(),
		/** SHA-256 of the default this edit was based on, to tell when a newer default arrived. */
		defaultHash: text('default_hash').notNull()
	},
	(t) => [index('skill_override_name').on(t.skillSet, t.name)]
);

export const libraryDocument = sqliteTable('library_document', {
	...entityColumns(),
	title: text('title'),
	filename: text('filename').notNull(),
	fileHash: text('file_hash').notNull(),
	mimeType: text('mime_type'),
	size: integer('size').notNull(),
	textStatus: text('text_status', { enum: ['extracted', 'failed', 'unsupported'] }).notNull()
});

/** Extracted text of a library document, apart from the versioned row. */
export const libraryDocumentText = sqliteTable('library_document_text', {
	documentId: text('document_id')
		.primaryKey()
		.references(() => libraryDocument.id),
	text: text('text').notNull(),
	pageStarts: text('page_starts', { mode: 'json' }).$type<number[]>().notNull(),
	extractedAt: integer('extracted_at', { mode: 'timestamp_ms' }).notNull()
});

/**
 * In-app AI jobs: one row per button press. Operational state, not audit data, so not versioned; the
 * proposals a job writes are versioned like any other write. Written only by src/lib/domain/jobs.ts.
 */
export const aiJob = sqliteTable(
	'ai_job',
	{
		id: text('id').primaryKey(),
		action: text('action').notNull(),
		engagementId: text('engagement_id'),
		userId: text('user_id').notNull(),
		model: text('model').notNull(),
		status: text('status', { enum: ['running', 'succeeded', 'failed', 'cancelled'] }).notNull(),
		context: text('context', { mode: 'json' }).notNull(),
		steps: text('steps', { mode: 'json' }).notNull(),
		summary: text('summary'),
		error: text('error'),
		cancelRequested: integer('cancel_requested').notNull().default(0),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
		finishedAt: integer('finished_at', { mode: 'timestamp_ms' })
	},
	(t) => [
		index('ai_job_engagement_idx').on(t.engagementId, t.createdAt),
		index('ai_job_user_idx').on(t.userId)
	]
);

/**
 * What each model call of an in-app AI run used (#157): tokens and the cost the gateway reported, with
 * the run, engagement and person. Usage data like ai_job, not a versioned item: written once, never
 * changed. Calls filled in later from the gateway's spend logs (#159) have source gateway_log; the
 * gateway's call id keeps a call from being counted twice.
 */
export const aiUsage = sqliteTable(
	'ai_usage',
	{
		id: text('id').primaryKey(),
		jobId: text('job_id'),
		engagementId: text('engagement_id'),
		userId: text('user_id'),
		action: text('action'),
		model: text('model').notNull(),
		promptTokens: integer('prompt_tokens'),
		completionTokens: integer('completion_tokens'),
		cost: real('cost'),
		requestId: text('request_id'),
		source: text('source', { enum: ['live', 'gateway_log'] }).notNull(),
		at: integer('at', { mode: 'timestamp_ms' }).notNull()
	},
	(t) => [
		uniqueIndex('ai_usage_request_idx').on(t.requestId),
		index('ai_usage_engagement_idx').on(t.engagementId, t.at),
		index('ai_usage_job_idx').on(t.jobId)
	]
);

/**
 * Failed sign-in, set-up code and token attempts per account or client address, for rate limiting
 * and lock-out. Written only by src/lib/domain/throttle.ts.
 */
export const authThrottle = sqliteTable('auth_throttle', {
	key: text('key').primaryKey(),
	failures: integer('failures').notNull(),
	windowStart: integer('window_start', { mode: 'timestamp_ms' }).notNull(),
	lockedUntil: integer('locked_until', { mode: 'timestamp_ms' })
});

/**
 * Passkeys (#87): WebAuthn public keys a person signs in with. Credentials like password hashes:
 * not versioned and never copied into revisions. A public key is not a secret, but it is nobody
 * else's business either. Written only by src/lib/domain/passkeys.ts.
 */
export const passkey = sqliteTable(
	'passkey',
	{
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id),
		/** The credential id the authenticator chose, base64url. */
		credentialId: text('credential_id').notNull(),
		/** The COSE public key, base64url. */
		publicKey: text('public_key').notNull(),
		/** The authenticator's signature counter; 0 for those that do not count. */
		counter: integer('counter').notNull().default(0),
		transports: text('transports', { mode: 'json' }),
		/** Synced between the person's devices by their passkey provider, or bound to one device. */
		synced: integer('synced', { mode: 'boolean' }).notNull().default(false),
		name: text('name').notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
		lastUsedAt: integer('last_used_at', { mode: 'timestamp_ms' })
	},
	(t) => [uniqueIndex('passkey_credential').on(t.credentialId), index('passkey_user').on(t.userId)]
);

/**
 * One-time WebAuthn challenges, kept for the few minutes between asking the browser and checking its
 * answer. The id is the SHA-256 of a cookie value, so a challenge works only in the browser that
 * asked for it, and once.
 */
export const webauthnChallenge = sqliteTable('webauthn_challenge', {
	id: text('id').primaryKey(),
	purpose: text('purpose', { enum: ['register', 'sign_in'] }).notNull(),
	userId: text('user_id'),
	challenge: text('challenge').notNull(),
	expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull()
});

/**
 * One-time sign-in codes sent by email (#88): recovery when a passkey is lost, and the way in for a
 * device that cannot hold one. The id is the SHA-256 of a cookie value, so a code works only in the
 * browser that asked for it; the code and the link are stored only as hashes. A row exists for an
 * address without an account too (user_id null), so the app behaves the same for both.
 * Written only by src/lib/domain/sign-in-codes.ts.
 */
export const signInCode = sqliteTable('sign_in_code', {
	id: text('id').primaryKey(),
	userId: text('user_id'),
	email: text('email').notNull(),
	codeHash: text('code_hash').notNull(),
	linkHash: text('link_hash').notNull(),
	/** Where to go after signing in. */
	next: text('next'),
	attempts: integer('attempts').notNull().default(0),
	createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
	expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull()
});

/**
 * Invitation links sent by email (#90). The id is the SHA-256 of the link's token; the token is
 * never stored. A person has at most one open invitation: sending again replaces the earlier one.
 * Rows are kept after use so a dead link can say what happened to it. Access infrastructure like
 * sessions: not versioned (the person's history carries "Invited" and "Joined"). Written only by
 * src/lib/domain/invitations.ts.
 */
export const invitation = sqliteTable(
	'invitation',
	{
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id),
		/** The address it was sent to; a link stops working when the person's email is changed. */
		email: text('email').notNull(),
		invitedBy: text('invited_by').notNull(),
		state: text('state', { enum: ['open', 'used', 'withdrawn', 'replaced'] }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull()
	},
	(t) => [index('invitation_user').on(t.userId)]
);

/**
 * What the instance tried to send by email (#86): when, to whom, which kind, and whether the mail
 * server took it. No message text, links or codes. Infrastructure like sessions: not versioned.
 * Written only by src/lib/domain/email.ts, which keeps the newest few hundred rows.
 */
export const emailLog = sqliteTable(
	'email_log',
	{
		id: text('id').primaryKey(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
		kind: text('kind').notNull(),
		recipient: text('recipient').notNull(),
		status: text('status', { enum: ['sent', 'failed'] }).notNull(),
		error: text('error')
	},
	(t) => [index('email_log_created').on(t.createdAt)]
);

/**
 * OAuth 2.0 for /mcp (#75): clients registered dynamically (RFC 7591), one-time authorization codes,
 * and tokens. Access infrastructure like sessions and personal tokens: not versioned, secrets stored
 * only as SHA-256 hashes. Written only by src/lib/domain/oauth.ts.
 */
export const oauthClient = sqliteTable('oauth_client', {
	clientId: text('client_id').primaryKey(),
	secretHash: text('secret_hash'),
	name: text('name').notNull(),
	redirectUris: text('redirect_uris', { mode: 'json' }).notNull(),
	authMethod: text('auth_method').notNull(),
	clientUri: text('client_uri'),
	createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull()
});

export const oauthCode = sqliteTable('oauth_code', {
	codeHash: text('code_hash').primaryKey(),
	clientId: text('client_id')
		.notNull()
		.references(() => oauthClient.clientId),
	userId: text('user_id')
		.notNull()
		.references(() => user.id),
	redirectUri: text('redirect_uri').notNull(),
	codeChallenge: text('code_challenge').notNull(),
	resource: text('resource').notNull(),
	scope: text('scope').notNull(),
	expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
	usedAt: integer('used_at', { mode: 'timestamp_ms' }),
	grantId: text('grant_id')
});

/**
 * One row per issued token pair. A grant is what the person approved; refreshing rotates the pair
 * within the grant, and revoking the grant ends every pair in it.
 */
export const oauthToken = sqliteTable(
	'oauth_token',
	{
		id: text('id').primaryKey(),
		grantId: text('grant_id').notNull(),
		clientId: text('client_id')
			.notNull()
			.references(() => oauthClient.clientId),
		userId: text('user_id')
			.notNull()
			.references(() => user.id),
		accessHash: text('access_hash').notNull(),
		refreshHash: text('refresh_hash').notNull(),
		resource: text('resource').notNull(),
		scope: text('scope').notNull(),
		accessExpiresAt: integer('access_expires_at', { mode: 'timestamp_ms' }).notNull(),
		refreshExpiresAt: integer('refresh_expires_at', { mode: 'timestamp_ms' }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
		lastUsedAt: integer('last_used_at', { mode: 'timestamp_ms' }),
		/** Set when the pair was refreshed (rotated) or revoked; a used refresh token never works again. */
		rotatedAt: integer('rotated_at', { mode: 'timestamp_ms' }),
		revokedAt: integer('revoked_at', { mode: 'timestamp_ms' })
	},
	(t) => [
		uniqueIndex('oauth_token_access').on(t.accessHash),
		uniqueIndex('oauth_token_refresh').on(t.refreshHash),
		index('oauth_token_grant').on(t.grantId),
		index('oauth_token_user').on(t.userId)
	]
);
