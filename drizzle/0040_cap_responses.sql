CREATE TABLE `cap_response` (
	`id` text PRIMARY KEY NOT NULL,
	`current_version` integer NOT NULL,
	`created_at` integer NOT NULL,
	`created_by` text NOT NULL,
	`updated_at` integer NOT NULL,
	`updated_by` text NOT NULL,
	`deleted` integer DEFAULT false NOT NULL,
	`engagement_id` text NOT NULL,
	`finding_id` text NOT NULL,
	`decision` text NOT NULL,
	`dispute_reason` text,
	`correction` text,
	`root_cause` text,
	`action` text,
	`owner` text,
	`due_date` text,
	`received_on` text,
	`source_artifact_id` text,
	`dispute_outcome` text,
	`dispute_note` text,
	`proposed` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`engagement_id`) REFERENCES `engagement`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`finding_id`) REFERENCES `finding`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `cap_response_engagement` ON `cap_response` (`engagement_id`);--> statement-breakpoint
CREATE INDEX `cap_response_finding` ON `cap_response` (`finding_id`);--> statement-breakpoint
CREATE TABLE `report_version` (
	`id` text PRIMARY KEY NOT NULL,
	`current_version` integer NOT NULL,
	`created_at` integer NOT NULL,
	`created_by` text NOT NULL,
	`updated_at` integer NOT NULL,
	`updated_by` text NOT NULL,
	`deleted` integer DEFAULT false NOT NULL,
	`engagement_id` text NOT NULL,
	`label` text NOT NULL,
	`change` text NOT NULL,
	`artifact_id` text,
	`issued_on` text NOT NULL,
	`override_reason` text,
	FOREIGN KEY (`engagement_id`) REFERENCES `engagement`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `report_version_label` ON `report_version` (`engagement_id`,`label`);