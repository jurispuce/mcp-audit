ALTER TABLE `finding_value` ADD `mark` text;--> statement-breakpoint
ALTER TABLE `finding_value` ADD `meaning` text;--> statement-breakpoint
ALTER TABLE `finding_value` ADD `active` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
-- Existing scales get the report marks and meanings of the default scale (#164), by code; a value an
-- engagement added itself keeps none until someone writes them.
UPDATE `finding_value` SET
	`mark` = CASE `code` WHEN 'na' THEN 'NV' WHEN 'c' THEN 'C' WHEN 'cp' THEN 'C' WHEN 'cn' THEN 'C' WHEN 'ofi' THEN 'OFI' WHEN 'obs' THEN 'O' WHEN 'minor' THEN 'MiN' WHEN 'major' THEN 'MaN' END,
	`meaning` = CASE `code`
		WHEN 'na' THEN 'Not verified: could not be assessed. The reason is stated under limitations.'
		WHEN 'c' THEN 'Evidence is sufficient to conclude the requirement is met.'
		WHEN 'cp' THEN 'Met, and something is done notably well.'
		WHEN 'cn' THEN 'Met, with a remark worth recording.'
		WHEN 'ofi' THEN 'Met; a change would make it more effective. No action required.'
		WHEN 'obs' THEN 'Met today; likely to become a non-conformity if left as it is.'
		WHEN 'minor' THEN 'Obtained evidence shows a requirement is not met, in a limited way.'
		WHEN 'major' THEN 'A failure that puts the management system’s results in doubt.'
	END
WHERE `mark` IS NULL AND `meaning` IS NULL;
