ALTER TABLE `assessment_unit` ADD `excluded_reason` text;--> statement-breakpoint
ALTER TABLE `assessment_unit` ADD `proposed_exclusion_reason` text;--> statement-breakpoint
-- #201: exclusion moves from the limitation to each requirement. A requirement whose finding names a
-- limitation the auditor excluded (#194) stays excluded, with that limitation's reason (or text).
UPDATE `assessment_unit` SET `excluded_reason` = (
  SELECT coalesce(nullif(trim(l.`reason`), ''), l.`text`)
    FROM `finding` f, json_each(f.`limitation_ids`) j
    JOIN `limitation` l ON l.`id` = j.`value`
   WHERE f.`assessment_unit_id` = `assessment_unit`.`id` AND f.`deleted` = 0
     AND l.`deleted` = 0 AND l.`treatment` = 'excluded'
   LIMIT 1
) WHERE `excluded_reason` IS NULL AND EXISTS (
  SELECT 1 FROM `finding` f, json_each(f.`limitation_ids`) j
    JOIN `limitation` l ON l.`id` = j.`value`
   WHERE f.`assessment_unit_id` = `assessment_unit`.`id` AND f.`deleted` = 0
     AND l.`deleted` = 0 AND l.`treatment` = 'excluded'
);--> statement-breakpoint
ALTER TABLE `limitation` DROP COLUMN `treatment`;
