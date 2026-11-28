CREATE TABLE `friend_requests` (
	`from_id` text NOT NULL,
	`to_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`declined_at` integer,
	`cancelled_at` integer,
	PRIMARY KEY(`from_id`, `to_id`),
	FOREIGN KEY (`from_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`to_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "friend_requests_not_self" CHECK("friend_requests"."from_id" <> "friend_requests"."to_id")
);
--> statement-breakpoint
CREATE INDEX `friend_requests_to_id_idx` ON `friend_requests` (`to_id`);