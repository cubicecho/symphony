ALTER TABLE "wiring_overrides" ADD COLUMN "package_id" uuid;--> statement-breakpoint
ALTER TABLE "wiring_overrides" ADD COLUMN "package_key" text;--> statement-breakpoint
ALTER TABLE "wiring_overrides" ADD CONSTRAINT "uq_wiring_overrides_package_key" UNIQUE("package_id","package_key");--> statement-breakpoint
ALTER TABLE "wiring_overrides" ADD CONSTRAINT "wiring_overrides_package_id_packages_id_fkey" FOREIGN KEY ("package_id") REFERENCES "packages"("id") ON DELETE SET NULL;