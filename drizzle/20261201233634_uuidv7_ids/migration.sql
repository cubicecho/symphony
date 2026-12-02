ALTER TABLE "items" ALTER COLUMN "id" SET DEFAULT uuidv7();--> statement-breakpoint
ALTER TABLE "modules" ALTER COLUMN "id" SET DEFAULT uuidv7();--> statement-breakpoint
ALTER TABLE "upstreams" ALTER COLUMN "id" SET DEFAULT uuidv7();--> statement-breakpoint
ALTER TABLE "concepts" ALTER COLUMN "id" SET DEFAULT uuidv7();--> statement-breakpoint
ALTER TABLE "concept_proposals" ALTER COLUMN "id" SET DEFAULT uuidv7();--> statement-breakpoint
ALTER TABLE "graphs" ALTER COLUMN "id" SET DEFAULT uuidv7();--> statement-breakpoint
ALTER TABLE "wiring_overrides" ALTER COLUMN "id" SET DEFAULT uuidv7();--> statement-breakpoint
CREATE INDEX "ix_concept_proposals_graph" ON "concept_proposals" ("graph_id");--> statement-breakpoint
CREATE INDEX "ix_concept_proposals_concept" ON "concept_proposals" ("concept_id");--> statement-breakpoint
CREATE INDEX "ix_items_module" ON "items" ("module_id");