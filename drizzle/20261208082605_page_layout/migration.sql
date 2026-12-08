ALTER TABLE "pages" ADD COLUMN "layout" text DEFAULT 'grid' NOT NULL;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "ck_pages_layout" CHECK ("layout" in ('grid', 'tabs'));