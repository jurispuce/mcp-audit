ALTER TABLE `artifact` ADD `report_late` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `event` ADD `post_audit` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `finding` ADD `proposed_revision` text;--> statement-breakpoint
-- #206: the "Findings review" event that Add evidence made (#179) is the engagement's Post-audit review.
UPDATE `event` SET `post_audit` = 1 WHERE `title` = 'Findings review' AND `deleted` = 0 AND `proposed` = 0;
