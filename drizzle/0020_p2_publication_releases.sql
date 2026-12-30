CREATE TABLE `publication_release_contents` (
	`project_id` text NOT NULL,
	`chapter_id` text NOT NULL,
	`source_hash` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	PRIMARY KEY(`project_id`, `chapter_id`, `source_hash`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `publication_release_items` (
	`release_id` text NOT NULL,
	`chapter_id` text NOT NULL,
	`source_hash` text NOT NULL,
	`position` integer NOT NULL,
	`chapter_revision` integer NOT NULL,
	`visible` integer NOT NULL,
	`published_at` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`release_id`, `chapter_id`),
	FOREIGN KEY (`release_id`) REFERENCES `publication_releases`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `publication_releases` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`revision` integer NOT NULL,
	`book_payload` text NOT NULL,
	`capture_token` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_publication_releases_project` ON `publication_releases` (`project_id`,`revision`);