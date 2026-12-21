CREATE TABLE "lab_manual_session" (
	"conversation_id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text,
	"expires_at" timestamp NOT NULL
);
--> statement-breakpoint
ALTER TABLE "lab_manual_session" ADD CONSTRAINT "lab_manual_session_conversation_id_conversation_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_manual_session" ADD CONSTRAINT "lab_manual_session_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_manual_session" ADD CONSTRAINT "lab_manual_session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lab_manual_session_expiry_idx" ON "lab_manual_session" USING btree ("expires_at");