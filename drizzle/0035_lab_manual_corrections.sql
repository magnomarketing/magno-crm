CREATE TABLE "lab_manual_correction" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"created_by_user_id" text,
	"question" text NOT NULL,
	"reply" text NOT NULL,
	"expected" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "lab_manual_correction" ADD CONSTRAINT "lab_manual_correction_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_manual_correction" ADD CONSTRAINT "lab_manual_correction_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lab_manual_correction_org_date_idx" ON "lab_manual_correction" USING btree ("organization_id","created_at");