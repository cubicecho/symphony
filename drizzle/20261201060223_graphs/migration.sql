CREATE TABLE "graph_upstreams" (
	"graph_id" uuid,
	"upstream_id" uuid,
	CONSTRAINT "graph_upstreams_pkey" PRIMARY KEY("graph_id","upstream_id")
);
--> statement-breakpoint
CREATE TABLE "graphs" (
	"id" uuid PRIMARY KEY,
	"name" text NOT NULL UNIQUE,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "concepts" DROP CONSTRAINT "concepts_name_key";--> statement-breakpoint
ALTER TABLE "concept_proposals" ADD COLUMN "graph_id" uuid;--> statement-breakpoint
ALTER TABLE "concepts" ADD COLUMN "graph_id" uuid;--> statement-breakpoint
ALTER TABLE "wiring_overrides" ADD COLUMN "id" uuid;--> statement-breakpoint
-- Hand-added: existing overrides need an id before it becomes the key.
UPDATE "wiring_overrides" SET "id" = gen_random_uuid();--> statement-breakpoint
ALTER TABLE "wiring_overrides" ADD COLUMN "graph_id" uuid;--> statement-breakpoint
ALTER TABLE "wiring_overrides" DROP CONSTRAINT "wiring_overrides_pkey";--> statement-breakpoint
ALTER TABLE "wiring_overrides" ADD PRIMARY KEY ("id");--> statement-breakpoint
ALTER TABLE "wiring_overrides" ALTER COLUMN "source" SET NOT NULL;--> statement-breakpoint
-- Hand-added: concepts used to belong to the one unified API. What is stored moves into a first graph, named "main"
-- (or "main-concepts" when an upstream already is), holding the upstreams its concepts and pending proposals name.
INSERT INTO "graphs" ("id", "name")
SELECT gen_random_uuid(), CASE WHEN EXISTS (SELECT 1 FROM "upstreams" WHERE "name" = 'main') THEN 'main-concepts' ELSE 'main' END
WHERE EXISTS (SELECT 1 FROM "concepts") OR EXISTS (SELECT 1 FROM "concept_proposals");--> statement-breakpoint
INSERT INTO "graph_upstreams" ("graph_id", "upstream_id")
SELECT DISTINCT g."id", u."id"
FROM "graphs" g
CROSS JOIN (
	SELECT "definition" FROM "concepts"
	UNION ALL
	SELECT "definition" FROM "concept_proposals" WHERE "status" = 'pending'
) d
CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(d."definition" -> 'members') = 'array' THEN d."definition" -> 'members' ELSE '[]'::jsonb END) AS m
JOIN "upstreams" u ON u."name" = m ->> 'upstream';--> statement-breakpoint
UPDATE "concepts" SET "graph_id" = (SELECT "id" FROM "graphs");--> statement-breakpoint
UPDATE "concept_proposals" SET "graph_id" = (SELECT "id" FROM "graphs");--> statement-breakpoint
-- The overrides of the graph's sources go with it; the rest stay with the unified API.
UPDATE "wiring_overrides" SET "graph_id" = (SELECT "id" FROM "graphs")
WHERE "source" = 'symphony_concepts' OR "source" IN (SELECT u."name" FROM "upstreams" u JOIN "graph_upstreams" gu ON gu."upstream_id" = u."id");--> statement-breakpoint
ALTER TABLE "concept_proposals" ALTER COLUMN "graph_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "concepts" ALTER COLUMN "graph_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "concepts" ADD CONSTRAINT "uq_concepts_graph_name" UNIQUE("graph_id","name");--> statement-breakpoint
ALTER TABLE "wiring_overrides" ADD CONSTRAINT "uq_wiring_overrides_graph_source" UNIQUE NULLS NOT DISTINCT("graph_id","source");--> statement-breakpoint
CREATE INDEX "ix_graph_upstreams_upstream" ON "graph_upstreams" ("upstream_id");--> statement-breakpoint
ALTER TABLE "concept_proposals" ADD CONSTRAINT "concept_proposals_graph_id_graphs_id_fkey" FOREIGN KEY ("graph_id") REFERENCES "graphs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "concepts" ADD CONSTRAINT "concepts_graph_id_graphs_id_fkey" FOREIGN KEY ("graph_id") REFERENCES "graphs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "graph_upstreams" ADD CONSTRAINT "graph_upstreams_graph_id_graphs_id_fkey" FOREIGN KEY ("graph_id") REFERENCES "graphs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "graph_upstreams" ADD CONSTRAINT "graph_upstreams_upstream_id_upstreams_id_fkey" FOREIGN KEY ("upstream_id") REFERENCES "upstreams"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "wiring_overrides" ADD CONSTRAINT "wiring_overrides_graph_id_graphs_id_fkey" FOREIGN KEY ("graph_id") REFERENCES "graphs"("id") ON DELETE CASCADE;