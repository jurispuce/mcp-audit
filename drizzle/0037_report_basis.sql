CREATE TABLE `limitation` (
	`id` text PRIMARY KEY NOT NULL,
	`current_version` integer NOT NULL,
	`created_at` integer NOT NULL,
	`created_by` text NOT NULL,
	`updated_at` integer NOT NULL,
	`updated_by` text NOT NULL,
	`deleted` integer DEFAULT false NOT NULL,
	`engagement_id` text NOT NULL,
	`ref_code` text NOT NULL,
	`text` text NOT NULL,
	`reason` text,
	`proposed` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`engagement_id`) REFERENCES `engagement`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `limitation_engagement` ON `limitation` (`engagement_id`);--> statement-breakpoint
ALTER TABLE `engagement` ADD `report_basis` text;--> statement-breakpoint
ALTER TABLE `finding` ADD `limitation_ids` text DEFAULT '[]' NOT NULL;