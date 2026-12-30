CREATE TABLE `reference_items` (
	`run_id` text NOT NULL,
	`project_id` text NOT NULL,
	`ref_index` integer NOT NULL,
	`resource_type` text NOT NULL,
	`resource_id` text NOT NULL,
	PRIMARY KEY(`run_id`, `ref_index`),
	FOREIGN KEY (`run_id`) REFERENCES `reference_runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_reference_item_resource` ON `reference_items` (`project_id`,`resource_type`,`resource_id`,`run_id`);--> statement-breakpoint
ALTER TABLE `reference_runs` ADD `refs_indexed` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_reference_unindexed` ON `reference_runs` (`project_id`,`refs_indexed`,`stale`);--> statement-breakpoint
CREATE INDEX `idx_consistency_latest` ON `consistency_checks` (`project_id`,`chapter_id`,`created_at`,`id`);