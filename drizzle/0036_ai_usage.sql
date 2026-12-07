CREATE TABLE `ai_usage` (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` text,
	`engagement_id` text,
	`user_id` text,
	`action` text,
	`model` text NOT NULL,
	`prompt_tokens` integer,
	`completion_tokens` integer,
	`cost` real,
	`request_id` text,
	`source` text NOT NULL,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_usage_request_idx` ON `ai_usage` (`request_id`);--> statement-breakpoint
CREATE INDEX `ai_usage_engagement_idx` ON `ai_usage` (`engagement_id`,`at`);--> statement-breakpoint
CREATE INDEX `ai_usage_job_idx` ON `ai_usage` (`job_id`);