CREATE TABLE "packages" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"name" text NOT NULL UNIQUE,
	"version" text NOT NULL,
	"source" text NOT NULL,
	"ref" text,
	"commit" text,
	"manifest" jsonb NOT NULL,
	"bindings" jsonb DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "concepts" ADD COLUMN "package_id" uuid;--> statement-breakpoint
ALTER TABLE "concepts" ADD COLUMN "package_key" text;--> statement-breakpoint
ALTER TABLE "graphs" ADD COLUMN "package_id" uuid;--> statement-breakpoint
ALTER TABLE "graphs" ADD COLUMN "package_key" text;--> statement-breakpoint
ALTER TABLE "module_upstreams" ADD COLUMN "alias" text;--> statement-breakpoint
UPDATE "module_upstreams" mu SET "alias" = coalesce(
  (SELECT u."name" FROM "upstreams" u WHERE u."id" = mu."upstream_id"),
  (SELECT g."name" FROM "graphs" g WHERE g."id" = mu."upstream_id"),
  CASE WHEN mu."upstream_id" = '00000000-0000-4000-8000-000000000001' THEN 'unified' END,
  mu."upstream_id"::text
);--> statement-breakpoint
ALTER TABLE "module_upstreams" ALTER COLUMN "alias" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "modules" ADD COLUMN "slug" text;--> statement-breakpoint
UPDATE "modules" m SET "slug" = s."slug" FROM (
  SELECT "id",
    CASE WHEN row_number() OVER (PARTITION BY base ORDER BY "created_at", "id") = 1 THEN base
      ELSE rtrim(left(base, 67), '-') || '-' || right("id"::text, 12) END AS "slug"
  FROM (
    SELECT "id", "created_at",
      coalesce(nullif(trim(both '-' from left(
        regexp_replace(lower(regexp_replace(normalize("name", NFKD), '[\u0300-\u036f]', '', 'g')), '[^a-z0-9]+', '-', 'g'), 80
      )), ''), 'module') AS base
    FROM "modules"
  ) b
) s WHERE m."id" = s."id";--> statement-breakpoint
ALTER TABLE "modules" ALTER COLUMN "slug" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "modules" ADD COLUMN "package_id" uuid;--> statement-breakpoint
ALTER TABLE "modules" ADD COLUMN "package_key" text;--> statement-breakpoint
ALTER TABLE "modules" ADD COLUMN "package_source_hash" text;--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "package_id" uuid;--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "package_key" text;--> statement-breakpoint
ALTER TABLE "concepts" ADD CONSTRAINT "uq_concepts_package_key" UNIQUE("package_id","package_key");--> statement-breakpoint
ALTER TABLE "graphs" ADD CONSTRAINT "uq_graphs_package_key" UNIQUE("package_id","package_key");--> statement-breakpoint
ALTER TABLE "module_upstreams" ADD CONSTRAINT "uq_module_upstreams_alias" UNIQUE("module_id","alias");--> statement-breakpoint
ALTER TABLE "modules" ADD CONSTRAINT "uq_modules_package_key" UNIQUE("package_id","package_key");--> statement-breakpoint
ALTER TABLE "modules" ADD CONSTRAINT "modules_slug_key" UNIQUE("slug");--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "uq_pages_package_key" UNIQUE("package_id","package_key");--> statement-breakpoint
ALTER TABLE "concepts" ADD CONSTRAINT "concepts_package_id_packages_id_fkey" FOREIGN KEY ("package_id") REFERENCES "packages"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "graphs" ADD CONSTRAINT "graphs_package_id_packages_id_fkey" FOREIGN KEY ("package_id") REFERENCES "packages"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "modules" ADD CONSTRAINT "modules_package_id_packages_id_fkey" FOREIGN KEY ("package_id") REFERENCES "packages"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_package_id_packages_id_fkey" FOREIGN KEY ("package_id") REFERENCES "packages"("id") ON DELETE SET NULL;