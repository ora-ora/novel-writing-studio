ALTER TABLE `setting_entries` ADD `effective_from_chapter_id` text;--> statement-breakpoint
ALTER TABLE `setting_entries` ADD `effective_until_chapter_id` text;--> statement-breakpoint
ALTER TABLE `setting_entries` ADD `fact_state` text DEFAULT 'fact' NOT NULL;--> statement-breakpoint
ALTER TABLE `setting_entries` ADD `foreshadow_stage` text DEFAULT 'unspecified' NOT NULL;--> statement-breakpoint
ALTER TABLE `setting_entries` ADD `evidence_start` integer;--> statement-breakpoint
ALTER TABLE `setting_entries` ADD `evidence_end` integer;