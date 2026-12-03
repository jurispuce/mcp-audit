ALTER TABLE `evidence_item` ADD `ref_code` text;--> statement-breakpoint
-- Existing planned evidence gets EV-1, EV-2, ... per engagement in plan order (#122): event date and
-- start time, then position. Removed items are numbered too, so a number is never reused.
UPDATE `evidence_item` SET `ref_code` = 'EV-' || (
	SELECT n FROM (
		SELECT x.id, ROW_NUMBER() OVER (
			PARTITION BY x.engagement_id
			ORDER BY coalesce(ev.date, '9999-12-31'), coalesce(ev.start_time, ''), x.position, x.created_at, x.id
		) AS n
		FROM `evidence_item` x LEFT JOIN `event` ev ON ev.id = x.event_id
	) r WHERE r.id = `evidence_item`.id
);--> statement-breakpoint
CREATE UNIQUE INDEX `evidence_item_ref` ON `evidence_item` (`engagement_id`,`ref_code`);
