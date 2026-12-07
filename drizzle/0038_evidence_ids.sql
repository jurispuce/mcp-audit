ALTER TABLE `artifact` ADD `register_code` text;--> statement-breakpoint
CREATE UNIQUE INDEX `artifact_register_code` ON `artifact` (`engagement_id`,`register_code`);--> statement-breakpoint
ALTER TABLE `event` ADD `register_code` text;--> statement-breakpoint
CREATE UNIQUE INDEX `event_register_code` ON `event` (`engagement_id`,`register_code`);--> statement-breakpoint
ALTER TABLE `finding` ADD `ref_code` text;--> statement-breakpoint
ALTER TABLE `finding` ADD `statement` text;--> statement-breakpoint
ALTER TABLE `finding` ADD `recommendation` text;--> statement-breakpoint
ALTER TABLE `finding` ADD `priority` text;--> statement-breakpoint
CREATE UNIQUE INDEX `finding_ref_code` ON `finding` (`engagement_id`,`ref_code`);--> statement-breakpoint
-- Existing evidence gets its register ID (#163), per engagement in the order it came: documents DOC-nn;
-- screenshots, exports and records SYS-nn, together with technical tests; interviews ITV-nn; site visits
-- and walkthroughs OBV-nn. Removed items are numbered too, so a number is never reused.
UPDATE `artifact` SET `register_code` = r.code FROM (
	SELECT id, prefix || '-' || printf('%02d', ROW_NUMBER() OVER (PARTITION BY engagement_id, prefix ORDER BY created_at, id)) AS code
	FROM (
		SELECT id, engagement_id, created_at, 'a' AS t,
			CASE
				WHEN kind = 'generated_report' THEN NULL
				WHEN kind IN ('evidence', 'record') OR mime_type LIKE 'image/%' OR mime_type LIKE '%spreadsheet%'
					OR mime_type LIKE '%csv%' OR mime_type LIKE '%excel%'
					OR lower(coalesce(filename, '')) LIKE '%.png' OR lower(coalesce(filename, '')) LIKE '%.jpg' OR lower(coalesce(filename, '')) LIKE '%.jpeg' OR lower(coalesce(filename, '')) LIKE '%.gif' OR lower(coalesce(filename, '')) LIKE '%.webp' OR lower(coalesce(filename, '')) LIKE '%.bmp' OR lower(coalesce(filename, '')) LIKE '%.heic' OR lower(coalesce(filename, '')) LIKE '%.heif' OR lower(coalesce(filename, '')) LIKE '%.tif' OR lower(coalesce(filename, '')) LIKE '%.tiff'
					OR lower(coalesce(filename, '')) LIKE '%.csv' OR lower(coalesce(filename, '')) LIKE '%.xlsx'
					OR lower(coalesce(filename, '')) LIKE '%.xls' OR lower(coalesce(filename, '')) LIKE '%.json'
					OR lower(coalesce(filename, '')) LIKE '%.log' THEN 'SYS'
				ELSE 'DOC'
			END AS prefix
		FROM `artifact`
		UNION ALL
		SELECT id, engagement_id, created_at, 'e' AS t,
			CASE format WHEN 'interview' THEN 'ITV' WHEN 'site_visit' THEN 'OBV' WHEN 'walkthrough' THEN 'OBV' WHEN 'technical_test' THEN 'SYS' END
		FROM `event`
	) WHERE prefix IS NOT NULL
) r WHERE r.id = `artifact`.`id` AND `artifact`.`register_code` IS NULL;--> statement-breakpoint
UPDATE `event` SET `register_code` = r.code FROM (
	SELECT id, prefix || '-' || printf('%02d', ROW_NUMBER() OVER (PARTITION BY engagement_id, prefix ORDER BY created_at, id)) AS code
	FROM (
		SELECT id, engagement_id, created_at,
			CASE
				WHEN kind = 'generated_report' THEN NULL
				WHEN kind IN ('evidence', 'record') OR mime_type LIKE 'image/%' OR mime_type LIKE '%spreadsheet%'
					OR mime_type LIKE '%csv%' OR mime_type LIKE '%excel%'
					OR lower(coalesce(filename, '')) LIKE '%.png' OR lower(coalesce(filename, '')) LIKE '%.jpg' OR lower(coalesce(filename, '')) LIKE '%.jpeg' OR lower(coalesce(filename, '')) LIKE '%.gif' OR lower(coalesce(filename, '')) LIKE '%.webp' OR lower(coalesce(filename, '')) LIKE '%.bmp' OR lower(coalesce(filename, '')) LIKE '%.heic' OR lower(coalesce(filename, '')) LIKE '%.heif' OR lower(coalesce(filename, '')) LIKE '%.tif' OR lower(coalesce(filename, '')) LIKE '%.tiff'
					OR lower(coalesce(filename, '')) LIKE '%.csv' OR lower(coalesce(filename, '')) LIKE '%.xlsx'
					OR lower(coalesce(filename, '')) LIKE '%.xls' OR lower(coalesce(filename, '')) LIKE '%.json'
					OR lower(coalesce(filename, '')) LIKE '%.log' THEN 'SYS'
				ELSE 'DOC'
			END AS prefix
		FROM `artifact`
		UNION ALL
		SELECT id, engagement_id, created_at,
			CASE format WHEN 'interview' THEN 'ITV' WHEN 'site_visit' THEN 'OBV' WHEN 'walkthrough' THEN 'OBV' WHEN 'technical_test' THEN 'SYS' END
		FROM `event`
	) WHERE prefix IS NOT NULL
) r WHERE r.id = `event`.`id` AND `event`.`register_code` IS NULL;--> statement-breakpoint
-- Existing findings get F-01, F-02, … per engagement in the order they were made.
UPDATE `finding` SET `ref_code` = r.code FROM (
	SELECT id, 'F-' || printf('%02d', ROW_NUMBER() OVER (PARTITION BY engagement_id ORDER BY created_at, id)) AS code FROM `finding`
) r WHERE r.id = `finding`.`id` AND `finding`.`ref_code` IS NULL;
