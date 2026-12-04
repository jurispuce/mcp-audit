-- Observation and opportunity for improvement (#145): every finding scale without them gets both,
-- after "Conformity with auditor note" and before the non-conformities. Values from position 4 on
-- move down two places. Each value added or moved gets a revision, as the domain write function would.
UPDATE `finding_value`
   SET `position` = `position` + 2,
       `current_version` = `current_version` + 1,
       `updated_at` = CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
 WHERE `position` >= 4
   AND NOT EXISTS (SELECT 1 FROM `finding_value` o WHERE o.`finding_scale_id` = `finding_value`.`finding_scale_id` AND o.`code` IN ('ofi', 'obs'));--> statement-breakpoint
INSERT INTO `finding_value` (`id`, `current_version`, `created_at`, `created_by`, `updated_at`, `updated_by`, `deleted`, `finding_scale_id`, `code`, `label`, `position`, `tone`, `is_nonconformity`)
SELECT lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
       1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER), s.`created_by`,
       CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER), s.`created_by`, 0,
       s.`id`, 'ofi', 'Opportunity for improvement', 4, 'info', 0
  FROM `finding_scale` s
 WHERE NOT EXISTS (SELECT 1 FROM `finding_value` o WHERE o.`finding_scale_id` = s.`id` AND o.`code` IN ('ofi', 'obs'));--> statement-breakpoint
INSERT INTO `finding_value` (`id`, `current_version`, `created_at`, `created_by`, `updated_at`, `updated_by`, `deleted`, `finding_scale_id`, `code`, `label`, `position`, `tone`, `is_nonconformity`)
SELECT lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
       1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER), s.`created_by`,
       CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER), s.`created_by`, 0,
       s.`id`, 'obs', 'Observation', 5, 'warn', 0
  FROM `finding_scale` s
 WHERE NOT EXISTS (SELECT 1 FROM `finding_value` o WHERE o.`finding_scale_id` = s.`id` AND o.`code` = 'obs');--> statement-breakpoint
INSERT INTO `revision` (`entity_type`, `entity_id`, `version`, `snapshot`, `author_user`, `author_agent`, `channel`, `note`, `reverted_from`, `created_at`)
SELECT 'finding_value', v.`id`, v.`current_version`,
       json_object('id', v.`id`, 'current_version', v.`current_version`, 'created_at', v.`created_at`,
                   'created_by', v.`created_by`, 'updated_at', v.`updated_at`, 'updated_by', v.`updated_by`,
                   'deleted', v.`deleted`, 'finding_scale_id', v.`finding_scale_id`, 'code', v.`code`,
                   'label', v.`label`, 'position', v.`position`, 'tone', v.`tone`,
                   'is_nonconformity', v.`is_nonconformity`),
       v.`updated_by`, NULL, 'ui', 'Observation and opportunity for improvement added to the scale', NULL, v.`updated_at`
  FROM `finding_value` v
 WHERE NOT EXISTS (SELECT 1 FROM `revision` r WHERE r.`entity_type` = 'finding_value' AND r.`entity_id` = v.`id` AND r.`version` = v.`current_version`);
