CREATE TABLE `publication_event_chapters` (
	`event_id` text NOT NULL,
	`chapter_id` text NOT NULL,
	`side` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`metadata` text DEFAULT '{}' NOT NULL,
	PRIMARY KEY(`event_id`, `chapter_id`, `side`),
	FOREIGN KEY (`event_id`) REFERENCES `publication_events`(`id`) ON UPDATE no action ON DELETE cascade
);
