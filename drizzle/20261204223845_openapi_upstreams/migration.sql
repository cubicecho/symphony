ALTER TABLE "upstreams" ADD COLUMN "kind" text DEFAULT 'graphql' NOT NULL;--> statement-breakpoint
ALTER TABLE "upstreams" ADD COLUMN "spec_url" text;--> statement-breakpoint
ALTER TABLE "upstreams" ADD CONSTRAINT "ck_upstreams_kind" CHECK ("kind" in ('graphql', 'openapi'));--> statement-breakpoint
ALTER TABLE "upstreams" ADD CONSTRAINT "ck_upstreams_spec_url" CHECK (("kind" = 'openapi') = ("spec_url" is not null));