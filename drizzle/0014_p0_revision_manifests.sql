CREATE TABLE `chapter_revision_contents` (
	`chapter_id` text NOT NULL,
	`project_id` text NOT NULL,
	`body_revision` integer NOT NULL,
	`outline_revision` integer NOT NULL,
	`title` text NOT NULL,
	`synopsis` text NOT NULL,
	`body` text NOT NULL,
	PRIMARY KEY(`chapter_id`, `body_revision`, `outline_revision`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_revision_content_project` ON `chapter_revision_contents` (`project_id`);--> statement-breakpoint
CREATE TABLE `project_snapshot_items` (
	`snapshot_id` text NOT NULL,
	`kind` text NOT NULL,
	`item_id` text NOT NULL,
	`payload` text NOT NULL,
	PRIMARY KEY(`snapshot_id`, `kind`, `item_id`),
	FOREIGN KEY (`snapshot_id`) REFERENCES `project_snapshots`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
-- Add columns in place: never recreate the projects table and risk cascades.
ALTER TABLE projects ADD COLUMN project_revision INTEGER NOT NULL DEFAULT 1 CONSTRAINT positive_project_revision CHECK(project_revision>0);
--> statement-breakpoint
ALTER TABLE projects ADD COLUMN order_revision INTEGER NOT NULL DEFAULT 1 CONSTRAINT positive_order_revision CHECK(order_revision>0);
