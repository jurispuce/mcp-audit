ALTER TABLE `finding` ADD `proposed_statement` text;--> statement-breakpoint
ALTER TABLE `finding` ADD `proposed_limitation_ids` text;--> statement-breakpoint
ALTER TABLE `limitation` ADD `treatment` text DEFAULT 'not_verifiable' NOT NULL;