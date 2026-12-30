import {sql} from "drizzle-orm";
import { integer, sqliteTable, text, index, primaryKey, check } from "drizzle-orm/sqlite-core";

export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  premise: text("premise").notNull().default(""),
  summary: text("summary").notNull().default(""),
  storyBible: text("story_bible").notNull().default(""),
  mainline: text("mainline").notNull().default(""),
  importantNotes: text("important_notes").notNull().default(""),
  genre: text("genre").notNull().default(""),
  style: text("style").notNull().default(""),
  bookOutline:text("book_outline").notNull().default(""),
  tags:text("tags").notNull().default(""),
  updatedAt: text("updated_at").notNull(),
  workspaceId: text("workspace_id").notNull().default("legacy"),
  projectRevision: integer("project_revision").notNull().default(1),
  orderRevision: integer("order_revision").notNull().default(1),
  deletedAt: text("deleted_at"),
},t=>[check("positive_project_revision",sql`${t.projectRevision}>0`),check("positive_order_revision",sql`${t.orderRevision}>0`)]);

export const chapters = sqliteTable("chapters", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  position: integer("position").notNull(),
  title: text("title").notNull().default("未命名章节"),
  synopsis: text("synopsis").notNull().default(""),
  body: text("body").notNull().default(""),
  bodyRevision:integer("body_revision").notNull().default(1),
  memoryRevision:integer("memory_revision").notNull().default(0),
  outlineRevision: integer("outline_revision").notNull().default(1),
  bodyOutlineRevision: integer("body_outline_revision"),
  continuityReview: integer("continuity_review").notNull().default(0),
  updatedAt: text("updated_at").notNull(),
  memory: text("memory").notNull().default(""),
  deletedAt: text("deleted_at"),
}, (table) => [index("idx_chapters_project_position").on(table.projectId, table.position)]);

export const loreCards = sqliteTable("lore_cards", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  category: text("category").notNull().default("rule"),
  content: text("content").notNull().default(""),
  fromChapter: integer("from_chapter"),
  untilChapter: integer("until_chapter"),
  done: integer("done").notNull().default(0),
  updatedAt: text("updated_at").notNull(),
});

export const characters = sqliteTable("characters", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  role: text("role").notNull().default(""),
  goal: text("goal").notNull().default(""),
  traits: text("traits").notNull().default(""),
  relationships: text("relationships").notNull().default(""),
  secret: text("secret").notNull().default(""),
  arc: text("arc").notNull().default(""),
  fromChapter: integer("from_chapter"),
  untilChapter: integer("until_chapter"),
  updatedAt: text("updated_at").notNull(),
}, (table) => [index("idx_characters_project").on(table.projectId)]);

export const projectSnapshots = sqliteTable("project_snapshots", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  reason: text("reason").notNull(),
  payload: text("payload").notNull(),
  createdAt: text("created_at").notNull(),
});

export const generationDrafts = sqliteTable("generation_drafts", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  targetId: text("target_id"),
  content: text("content").notNull(),
  createdAt: text("created_at").notNull(),
});

export const generationQuota = sqliteTable("generation_quota", {
  day: text("day").notNull(),
  workspaceId: text("workspace_id").notNull(),
  calls: integer("calls").notNull().default(0),
}, (table) => [primaryKey({ columns: [table.day, table.workspaceId] })]);

export const settingEntries=sqliteTable("setting_entries",{
 id:text("id").primaryKey(),projectId:text("project_id").notNull().references(()=>projects.id),
 kind:text("kind").notNull(),name:text("name").notNull(),aliases:text("aliases").notNull().default("[]"),
 content:text("content").notNull(),status:text("status").notNull().default("candidate"),hard:integer("hard").notNull().default(0),
 revealPosition:integer("reveal_position"),revealChapterId:text("reveal_chapter_id"),sourceChapterId:text("source_chapter_id"),sourceRevision:integer("source_revision"),
 evidence:text("evidence").notNull().default(""),effectiveFromChapterId:text("effective_from_chapter_id"),effectiveUntilChapterId:text("effective_until_chapter_id"),factState:text("fact_state").notNull().default("fact"),foreshadowStage:text("foreshadow_stage").notNull().default("unspecified"),evidenceStart:integer("evidence_start"),evidenceEnd:integer("evidence_end"),version:integer("version").notNull().default(1),updatedAt:text("updated_at").notNull()
},table=>[index("idx_setting_project").on(table.projectId,table.status)]);
export const settingVersions=sqliteTable("setting_versions",{
 entryId:text("entry_id").notNull(),version:integer("version").notNull(),payload:text("payload").notNull(),createdAt:text("created_at").notNull()
},table=>[primaryKey({columns:[table.entryId,table.version]})]);
export const chapterMemories=sqliteTable("chapter_memories",{
 chapterId:text("chapter_id").primaryKey().references(()=>chapters.id),projectId:text("project_id").notNull().references(()=>projects.id),
 bodyRevision:integer("body_revision").notNull(),summary:text("summary").notNull(),facts:text("facts").notNull().default(""),
 candidates:text("candidates").notNull().default("[]"),updatedAt:text("updated_at").notNull()
});
export const referenceRuns=sqliteTable("reference_runs",{
 id:text("id").primaryKey(),projectId:text("project_id").notNull().references(()=>projects.id),chapterId:text("chapter_id"),
 kind:text("kind").notNull(),snapshot:text("snapshot").notNull(),refs:text("refs").notNull(),
 stale:integer("stale").notNull().default(0),adopted:integer("adopted").notNull().default(0),refsIndexed:integer("refs_indexed").notNull().default(0),createdAt:text("created_at").notNull()
},table=>[index("idx_reference_project").on(table.projectId,table.chapterId),index("idx_reference_unindexed").on(table.projectId,table.refsIndexed,table.stale)]);
export const consistencyChecks=sqliteTable("consistency_checks",{
 id:text("id").primaryKey(),projectId:text("project_id").notNull().references(()=>projects.id),chapterId:text("chapter_id"),runId:text("run_id"),
 draftHash:text("draft_hash").notNull(),findings:text("findings").notNull(),resolutions:text("resolutions").notNull().default("{}"),
 stale:integer("stale").notNull().default(0),createdAt:text("created_at").notNull()
},t=>[index("idx_consistency_latest").on(t.projectId,t.chapterId,t.createdAt,t.id)]);
export const extractionJobs=sqliteTable("extraction_jobs",{
 id:text("id").primaryKey(),projectId:text("project_id").notNull().references(()=>projects.id),chapters:text("chapters").notNull(),
 kind:text("kind").notNull().default("extract"),status:text("status").notNull().default("paused"),completed:text("completed").notNull().default("{}"),
 error:text("error").notNull().default(""),leaseOwner:text("lease_owner").notNull().default(""),leaseUntil:integer("lease_until").notNull().default(0),
 updatedAt:text("updated_at").notNull()
});

export const adminAttempts=sqliteTable("admin_attempts",{
 identity:text("identity").notNull(),bucket:integer("bucket").notNull(),attempts:integer("attempts").notNull().default(0)
},table=>[primaryKey({columns:[table.identity,table.bucket]})]);
export const publicationProfiles=sqliteTable("publication_profiles",{
 projectId:text("project_id").primaryKey().references(()=>projects.id),title:text("title").notNull().default(""),
 author:text("author").notNull().default(""),intro:text("intro").notNull().default(""),tags:text("tags").notNull().default(""),
 status:text("status").notNull().default("ongoing"),cover:text("cover").notNull().default(""),revision:integer("revision").notNull().default(1),
 updatedAt:text("updated_at").notNull()
});
export const publishedBooks=sqliteTable("published_books",{
 projectId:text("project_id").primaryKey().references(()=>projects.id),title:text("title").notNull(),author:text("author").notNull(),
 intro:text("intro").notNull(),tags:text("tags").notNull().default(""),status:text("status").notNull().default("ongoing"),
 cover:text("cover").notNull().default(""),visible:integer("visible").notNull().default(1),revision:integer("revision").notNull().default(1),
 publishedAt:text("published_at").notNull(),updatedAt:text("updated_at").notNull()
});
export const publishedChapters=sqliteTable("published_chapters",{
 projectId:text("project_id").notNull().references(()=>projects.id),chapterId:text("chapter_id").notNull(),
 title:text("title").notNull(),body:text("body").notNull(),position:integer("position").notNull(),
 sourceHash:text("source_hash").notNull(),revision:integer("revision").notNull().default(1),visible:integer("visible").notNull().default(1),
 publishedAt:text("published_at").notNull(),updatedAt:text("updated_at").notNull()
},table=>[primaryKey({columns:[table.projectId,table.chapterId]}),index("idx_published_order").on(table.projectId,table.visible,table.position)]);
export const publicationEvents=sqliteTable("publication_events",{
 id:text("id").primaryKey(),projectId:text("project_id").notNull().references(()=>projects.id),
 revision:integer("revision").notNull(),event:text("event").notNull(),payload:text("payload").notNull(),createdAt:text("created_at").notNull()
},table=>[index("idx_publication_history").on(table.projectId,table.createdAt)]);

// V2 snapshots store an immutable content row once per chapter revision and
// small per-snapshot manifests. Legacy snapshots remain readable.
export const chapterRevisionContents=sqliteTable("chapter_revision_contents",{
 chapterId:text("chapter_id").notNull(),projectId:text("project_id").notNull().references(()=>projects.id),
 bodyRevision:integer("body_revision").notNull(),outlineRevision:integer("outline_revision").notNull(),
 title:text("title").notNull(),synopsis:text("synopsis").notNull(),body:text("body").notNull()
},t=>[primaryKey({columns:[t.chapterId,t.bodyRevision,t.outlineRevision]}),index("idx_revision_content_project").on(t.projectId)]);
export const projectSnapshotItems=sqliteTable("project_snapshot_items",{
 snapshotId:text("snapshot_id").notNull().references(()=>projectSnapshots.id,{onDelete:"cascade"}),
 kind:text("kind").notNull(),itemId:text("item_id").notNull(),payload:text("payload").notNull()
},t=>[primaryKey({columns:[t.snapshotId,t.kind,t.itemId]})]);
// One adoption ID represents one immutable proposed mutation. Retrying a
// committed adoption returns its saved revision rather than applying it again.
export const draftAdoptions=sqliteTable("draft_adoptions",{
 id:text("id").primaryKey(),projectId:text("project_id").notNull().references(()=>projects.id),
 chapterId:text("chapter_id").notNull(),inputHash:text("input_hash").notNull(),
 bodyRevision:integer("body_revision").notNull(),outlineRevision:integer("outline_revision").notNull(),
 createdAt:text("created_at").notNull()
});
// Publishing history is sharded by chapter and side. Never aggregate long
// chapter bodies into the event header (which has D1's single-row ceiling).
export const publicationEventChapters=sqliteTable("publication_event_chapters",{
 eventId:text("event_id").notNull().references(()=>publicationEvents.id,{onDelete:"cascade"}),
 chapterId:text("chapter_id").notNull(),side:text("side").notNull(),title:text("title").notNull(),
 body:text("body").notNull(),metadata:text("metadata").notNull().default("{}")
},t=>[primaryKey({columns:[t.eventId,t.chapterId,t.side]})]);

// The task record contains only safe request metadata; API keys and provider
// endpoints are never persisted. Raw output checkpoints live in bounded rows.
export const generationTasks=sqliteTable("generation_tasks",{
 id:text("id").primaryKey(),projectId:text("project_id").notNull().references(()=>projects.id),
 chapterId:text("chapter_id"),kind:text("kind").notNull(),model:text("model").notNull(),
 hosted:integer("hosted").notNull().default(0),requestHash:text("request_hash").notNull(),
 requestMeta:text("request_meta").notNull().default("{}"),resultMeta:text("result_meta").notNull().default("{}"),
 status:text("status").notNull().default("running"),chunkCount:integer("chunk_count").notNull().default(0),
 outputChars:integer("output_chars").notNull().default(0),quotaCharged:integer("quota_charged").notNull().default(0),
 leaseUntil:integer("lease_until").notNull().default(0),errorCode:text("error_code").notNull().default(""),
 resumeOf:text("resume_of"),createdAt:text("created_at").notNull(),updatedAt:text("updated_at").notNull()
},t=>[index("idx_generation_tasks_project").on(t.projectId,t.createdAt)]);
export const generationTaskChunks=sqliteTable("generation_task_chunks",{
 taskId:text("task_id").notNull().references(()=>generationTasks.id,{onDelete:"cascade"}),
 sequence:integer("sequence").notNull(),text:text("text").notNull()
},t=>[primaryKey({columns:[t.taskId,t.sequence]})]);

// Lightweight inverted index into immutable reference records. Existing rows
// remain readable with a safe fallback until bounded backfill completes.
export const referenceItems=sqliteTable("reference_items",{
 runId:text("run_id").notNull().references(()=>referenceRuns.id,{onDelete:"cascade"}),
 projectId:text("project_id").notNull(),refIndex:integer("ref_index").notNull(),
 resourceType:text("resource_type").notNull(),resourceId:text("resource_id").notNull()
},t=>[primaryKey({columns:[t.runId,t.refIndex]}),index("idx_reference_item_resource").on(t.projectId,t.resourceType,t.resourceId,t.runId)]);

// Reader-visible releases are separate from the author's working revisions.
// Content is deduplicated by the exact public source hash; the release header
// and directory never mutate after capture.
export const publicationReleases=sqliteTable("publication_releases",{
 id:text("id").primaryKey(),projectId:text("project_id").notNull().references(()=>projects.id),
 revision:integer("revision").notNull(),bookPayload:text("book_payload").notNull(),
 captureToken:text("capture_token").notNull(),createdAt:text("created_at").notNull()
},t=>[index("idx_publication_releases_project").on(t.projectId,t.revision)]);
export const publicationReleaseContents=sqliteTable("publication_release_contents",{
 projectId:text("project_id").notNull().references(()=>projects.id),chapterId:text("chapter_id").notNull(),
 sourceHash:text("source_hash").notNull(),title:text("title").notNull(),body:text("body").notNull()
},t=>[primaryKey({columns:[t.projectId,t.chapterId,t.sourceHash]})]);
export const publicationReleaseItems=sqliteTable("publication_release_items",{
 releaseId:text("release_id").notNull().references(()=>publicationReleases.id,{onDelete:"cascade"}),
 chapterId:text("chapter_id").notNull(),sourceHash:text("source_hash").notNull(),position:integer("position").notNull(),
 chapterRevision:integer("chapter_revision").notNull(),visible:integer("visible").notNull(),
 publishedAt:text("published_at").notNull(),updatedAt:text("updated_at").notNull()
},t=>[primaryKey({columns:[t.releaseId,t.chapterId]})]);
