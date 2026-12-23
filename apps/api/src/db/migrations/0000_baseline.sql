-- Album Cloud v1.0.0 baseline schema (fresh PostgreSQL 17 deployment: 20 tables, 18 enums).
-- Matches apps/api/src/db/schema.ts 1:1 and is idempotent on re-execution.

DO $$ BEGIN CREATE TYPE "public"."album_item_type" AS ENUM('media'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."album_status" AS ENUM('draft', 'published', 'archived'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."album_visibility" AS ENUM('public', 'private', 'hidden'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."device_platform" AS ENUM('browser', 'unknown'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."folder_visibility" AS ENUM('public', 'private', 'hidden'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."grid_density" AS ENUM('small', 'medium'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."media_kind" AS ENUM('image', 'video'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."media_processing_status" AS ENUM('pending', 'ready', 'failed'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."media_publication_status" AS ENUM('draft', 'published', 'archived'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."new_arrival_campaign_status" AS ENUM('pending_window', 'sending', 'completed', 'cancelled', 'skipped'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."photo_sort_order" AS ENUM('desc', 'asc'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."push_delivery_status" AS ENUM('queued', 'sent', 'failed'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."recycle_bin_status" AS ENUM('trashed', 'restored', 'purged'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."recycle_resource_type" AS ENUM('media', 'album', 'folder'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."resumable_upload_status" AS ENUM('active', 'finalizing', 'completed', 'aborted'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."share_target_type" AS ENUM('album', 'folder'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."task_kind" AS ENUM('upload', 'transcode', 'translation', 'report'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint
DO $$ BEGIN CREATE TYPE "public"."task_status" AS ENUM('queued', 'running', 'retry', 'cancelled', 'succeeded', 'failed'); EXCEPTION WHEN duplicate_object THEN null; END $$;--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "organizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"storage_quota_bytes" bigint DEFAULT 5368709120 NOT NULL,
	"single_file_max_bytes" bigint DEFAULT 134217728 NOT NULL,
	"max_video_bytes" bigint DEFAULT 524288000 NOT NULL,
	"recycle_retention_days" integer DEFAULT 30 NOT NULL,
	"used_bytes" bigint DEFAULT 0 NOT NULL,
	"reserved_bytes" bigint DEFAULT 0 NOT NULL,
	"media_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "task_queue_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"kind" "public"."task_kind" NOT NULL,
	"payload" jsonb NOT NULL,
	"idempotency_key" text NOT NULL,
	"status" "public"."task_status" DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"worker_id" text,
	"lease_token" text,
	"lease_until" timestamp with time zone,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "resumable_upload_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"owner_id" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" "public"."resumable_upload_status" DEFAULT 'active' NOT NULL,
	"reservation_id" text,
	"finalization_owner" text,
	"finalization_lease_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"admin_user_id" uuid NOT NULL,
	"organization_id" uuid REFERENCES "public"."organizations"("id") ON DELETE set null,
	"device_name" text DEFAULT 'Browser' NOT NULL,
	"platform" "public"."device_platform" DEFAULT 'browser' NOT NULL,
	"revoked_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_agent_hint" text,
	CONSTRAINT "sessions_token_hash_unique" UNIQUE("token_hash")
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "media" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL REFERENCES "public"."organizations"("id") ON DELETE cascade,
	"storage_key" text NOT NULL,
	"original_name" text NOT NULL,
	"copy_text" text,
	"mime_type" text NOT NULL,
	"kind" "public"."media_kind" DEFAULT 'image' NOT NULL,
	"publication_status" "public"."media_publication_status" DEFAULT 'published' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"byte_size" bigint NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"sha256" text NOT NULL,
	"processing_error" text,
	"processing_status" "public"."media_processing_status" DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "media_storage_key_unique" UNIQUE("storage_key")
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "recycle_bin_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL REFERENCES "public"."organizations"("id") ON DELETE cascade,
	"resource_type" "public"."recycle_resource_type" NOT NULL,
	"resource_id" uuid NOT NULL,
	"deleted_at" timestamp with time zone NOT NULL,
	"purge_at" timestamp with time zone NOT NULL,
	"deleted_by" uuid,
	"original_state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" "public"."recycle_bin_status" DEFAULT 'trashed' NOT NULL,
	"restored_at" timestamp with time zone,
	"purged_at" timestamp with time zone,
	"storage_prefix" text,
	"cleanup_pending" boolean DEFAULT false NOT NULL,
	"cleanup_error" text,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "folders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL REFERENCES "public"."organizations"("id") ON DELETE cascade,
	"parent_id" uuid REFERENCES "public"."folders"("id") ON DELETE set null,
	"slug" text NOT NULL,
	"name" jsonb NOT NULL,
	"cover_media_id" uuid REFERENCES "public"."media"("id") ON DELETE set null,
	"is_pinned" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"visibility" "public"."folder_visibility" DEFAULT 'public' NOT NULL,
	"show_contact_button" boolean DEFAULT true NOT NULL,
	"watermark_enabled" boolean DEFAULT false NOT NULL,
	"allow_download" boolean DEFAULT true NOT NULL,
	"allow_share" boolean DEFAULT true NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "folders_no_self_parent_check" CHECK ("parent_id" IS NULL OR "parent_id" <> "id")
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "albums" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL REFERENCES "public"."organizations"("id") ON DELETE cascade,
	"folder_id" uuid REFERENCES "public"."folders"("id") ON DELETE set null,
	"title" text NOT NULL,
	"slug" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"status" "public"."album_status" DEFAULT 'published' NOT NULL,
	"visibility" "public"."album_visibility" DEFAULT 'public' NOT NULL,
	"cover_media_id" uuid REFERENCES "public"."media"("id") ON DELETE set null,
	"is_pinned" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"show_contact_button" boolean DEFAULT true NOT NULL,
	"watermark_enabled" boolean DEFAULT false NOT NULL,
	"allow_download" boolean DEFAULT true NOT NULL,
	"allow_share" boolean DEFAULT true NOT NULL,
	"default_grid_density" "public"."grid_density" DEFAULT 'small' NOT NULL,
	"photo_sort_order" "public"."photo_sort_order" DEFAULT 'desc' NOT NULL,
	"published_at" timestamp with time zone,
	"public_first_published_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "albums_slug_unique" UNIQUE("slug")
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "album_share_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL REFERENCES "public"."organizations"("id") ON DELETE cascade,
	"target_type" "public"."share_target_type" DEFAULT 'album' NOT NULL,
	"target_id" uuid NOT NULL,
	"album_id" uuid REFERENCES "public"."albums"("id") ON DELETE cascade,
	"folder_id" uuid REFERENCES "public"."folders"("id") ON DELETE cascade,
	"token_hash" text NOT NULL,
	"password_hash" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_by" uuid,
	"redeemed_at" timestamp with time zone,
	"access_session_hash" text,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "album_share_links_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "album_share_links_access_session_hash_unique" UNIQUE("access_session_hash"),
	CONSTRAINT "album_share_links_target_consistency_check" CHECK (("target_type" = 'album' AND "album_id" IS NOT NULL AND "folder_id" IS NULL AND "target_id" = "album_id") OR ("target_type" = 'folder' AND "folder_id" IS NOT NULL AND "album_id" IS NULL AND "target_id" = "folder_id"))
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "album_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"album_id" uuid NOT NULL REFERENCES "public"."albums"("id") ON DELETE cascade,
	"item_type" "public"."album_item_type" DEFAULT 'media' NOT NULL,
	"media_id" uuid NOT NULL REFERENCES "public"."media"("id") ON DELETE cascade,
	"caption" text,
	"sort_order" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "album_items_media_only_check" CHECK ("item_type" = 'media' AND "media_id" IS NOT NULL)
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "visitors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"visitor_key_hash" text NOT NULL,
	"new_arrival_alerts" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "visitors_visitor_key_hash_unique" UNIQUE("visitor_key_hash")
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "push_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"visitor_id" uuid NOT NULL REFERENCES "public"."visitors"("id") ON DELETE cascade,
	"endpoint_hash" text NOT NULL,
	"endpoint_ciphertext" text NOT NULL,
	"keys_ciphertext" text NOT NULL,
	"locale" text DEFAULT 'zh-CN' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"last_delivered_at" timestamp with time zone,
	"failure_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_subscriptions_endpoint_hash_unique" UNIQUE("endpoint_hash")
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "new_arrival_campaigns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL REFERENCES "public"."organizations"("id") ON DELETE cascade,
	"status" "public"."new_arrival_campaign_status" DEFAULT 'pending_window' NOT NULL,
	"trigger_source" text DEFAULT 'album_publish' NOT NULL,
	"custom_title" jsonb,
	"custom_body" jsonb,
	"window_ends_at" timestamp with time zone NOT NULL,
	"sent_at" timestamp with time zone,
	"target_audience_count" integer DEFAULT 0 NOT NULL,
	"sent_count" integer DEFAULT 0 NOT NULL,
	"failed_count" integer DEFAULT 0 NOT NULL,
	"skipped_cap_count" integer DEFAULT 0 NOT NULL,
	"click_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "new_arrival_campaign_items" (
	"campaign_id" uuid NOT NULL REFERENCES "public"."new_arrival_campaigns"("id") ON DELETE cascade,
	"album_id" uuid NOT NULL REFERENCES "public"."albums"("id") ON DELETE cascade,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "new_arrival_campaign_items_campaign_id_album_id_pk" PRIMARY KEY("campaign_id","album_id")
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "push_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campaign_id" uuid REFERENCES "public"."new_arrival_campaigns"("id") ON DELETE cascade,
	"subscription_id" uuid NOT NULL REFERENCES "public"."push_subscriptions"("id") ON DELETE cascade,
	"album_id" uuid REFERENCES "public"."albums"("id") ON DELETE cascade,
	"status" "public"."push_delivery_status" DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error_code" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "store_settings" (
	"organization_id" uuid NOT NULL REFERENCES "public"."organizations"("id") ON DELETE cascade,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_settings_organization_id_key_pk" PRIMARY KEY("organization_id","key")
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "audit_logs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"organization_id" uuid REFERENCES "public"."organizations"("id") ON DELETE set null,
	"admin_user_id" uuid,
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" uuid,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "short_links" (
	"code" text PRIMARY KEY NOT NULL,
	"target_type" text NOT NULL,
	"target_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "short_links_target_type_check" CHECK ("target_type" IN ('album', 'folder'))
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "social_profiles" (
	"handle" text PRIMARY KEY NOT NULL,
	"display_name" text NOT NULL,
	"social_links" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "api_idempotency_records" (
	"scope" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"status_code" integer NOT NULL,
	"response_body" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "api_idempotency_records_scope_idempotency_key_pk" PRIMARY KEY("scope","idempotency_key")
);--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "task_queue_org_idempotency_idx" ON "task_queue_tasks" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_queue_claim_idx" ON "task_queue_tasks" USING btree ("status","available_at","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "task_queue_lease_idx" ON "task_queue_tasks" USING btree ("status","lease_until");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "resumable_upload_status_lease_idx" ON "resumable_upload_sessions" USING btree ("status","finalization_lease_until");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "resumable_upload_organization_idx" ON "resumable_upload_sessions" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sessions_admin_user_id_idx" ON "sessions" USING btree ("admin_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sessions_organization_id_idx" ON "sessions" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "media_sha256_idx" ON "media" USING btree ("organization_id","sha256");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_organization_idx" ON "media" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_publication_sort_idx" ON "media" USING btree ("organization_id","publication_status","sort_order");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "recycle_bin_resource_idx" ON "recycle_bin_items" USING btree ("organization_id","resource_type","resource_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "recycle_bin_purge_idx" ON "recycle_bin_items" USING btree ("organization_id","status","purge_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "folders_org_slug_uidx" ON "folders" USING btree ("organization_id","slug") WHERE "deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "folders_org_parent_order_idx" ON "folders" USING btree ("organization_id","parent_id","is_pinned" DESC,"sort_order" ASC) WHERE "deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "albums_organization_idx" ON "albums" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "albums_org_folder_order_idx" ON "albums" USING btree ("organization_id","folder_id","is_pinned" DESC,"sort_order" ASC) WHERE "deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "albums_public_feed_idx" ON "albums" USING btree ("organization_id","status","visibility","updated_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "albums_public_arrivals_idx" ON "albums" USING btree ("organization_id","public_first_published_at") WHERE "deleted_at" IS NULL AND "status" = 'published' AND "visibility" = 'public';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "album_share_links_album_idx" ON "album_share_links" USING btree ("organization_id","album_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "album_share_links_target_idx" ON "album_share_links" USING btree ("organization_id","target_type","target_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "album_share_links_expiry_idx" ON "album_share_links" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "album_items_album_sort_idx" ON "album_items" USING btree ("album_id","sort_order");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "album_items_album_media_uidx" ON "album_items" USING btree ("album_id","media_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "push_subscriptions_visitor_idx" ON "push_subscriptions" USING btree ("visitor_id","active");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "new_arrival_campaigns_org_status_idx" ON "new_arrival_campaigns" USING btree ("organization_id","status","window_ends_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "new_arrival_campaigns_org_created_idx" ON "new_arrival_campaigns" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "new_arrival_campaign_items_album_idx" ON "new_arrival_campaign_items" USING btree ("album_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "push_deliveries_subscription_album_idx" ON "push_deliveries" USING btree ("subscription_id","album_id") WHERE "album_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "push_deliveries_campaign_subscription_uidx" ON "push_deliveries" USING btree ("campaign_id","subscription_id") WHERE "campaign_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "push_deliveries_subscription_sent_idx" ON "push_deliveries" USING btree ("subscription_id","status","sent_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "push_deliveries_album_status_idx" ON "push_deliveries" USING btree ("album_id","status") WHERE "album_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_logs_created_at_idx" ON "audit_logs" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_logs_org_created_idx" ON "audit_logs" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "short_links_target_uidx" ON "short_links" USING btree ("target_type","target_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "social_profiles_created_at_idx" ON "social_profiles" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "api_idempotency_records_expires_at_idx" ON "api_idempotency_records" USING btree ("expires_at");
