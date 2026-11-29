CREATE TABLE `slot_audience` (
	`slot_id` text NOT NULL,
	`user_id` text NOT NULL,
	PRIMARY KEY(`slot_id`, `user_id`),
	FOREIGN KEY (`slot_id`) REFERENCES `slots`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `slot_audience_user_id_idx` ON `slot_audience` (`user_id`);--> statement-breakpoint
ALTER TABLE `slots` ADD `audience` text DEFAULT 'all' NOT NULL;