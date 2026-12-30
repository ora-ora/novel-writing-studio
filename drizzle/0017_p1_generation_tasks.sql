CREATE TABLE `generation_task_chunks` (
	`task_id` text NOT NULL,
	`sequence` integer NOT NULL,
	`text` text NOT NULL,
	PRIMARY KEY(`task_id`, `sequence`),
	FOREIGN KEY (`task_id`) REFERENCES `generation_tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `generation_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`chapter_id` text,
	`kind` text NOT NULL,
	`model` text NOT NULL,
	`hosted` integer DEFAULT 0 NOT NULL,
	`request_hash` text NOT NULL,
	`request_meta` text DEFAULT '{}' NOT NULL,
	`result_meta` text DEFAULT '{}' NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`chunk_count` integer DEFAULT 0 NOT NULL,
	`output_chars` integer DEFAULT 0 NOT NULL,
	`quota_charged` integer DEFAULT 0 NOT NULL,
	`lease_until` integer DEFAULT 0 NOT NULL,
	`error_code` text DEFAULT '' NOT NULL,
	`resume_of` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_generation_tasks_project` ON `generation_tasks` (`project_id`,`created_at`);