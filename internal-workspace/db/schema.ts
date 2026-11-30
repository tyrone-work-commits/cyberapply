import { sqliteTable, text, integer, primaryKey } from 'drizzle-orm/sqlite-core';

export const workspaces = sqliteTable('cyber_workspaces', {
  ownerId: text('owner_id').primaryKey(),
  revision: integer('revision').notNull().default(0),
  payload: text('payload').notNull(),
  writeToken: text('write_token').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const revisions = sqliteTable('cyber_revisions', {
  ownerId: text('owner_id').notNull(),
  revision: integer('revision').notNull(),
  payload: text('payload').notNull(),
  action: text('action').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [primaryKey({columns: [table.ownerId, table.revision]})]);

// Immutable entity versions are shared by current and historical manifests.
export const workspaceRecords=sqliteTable('cyber_workspace_records',{
 ownerId:text('owner_id').notNull(),kind:text('kind').notNull(),id:text('id').notNull(),
 version:text('version').notNull(),payload:text('payload').notNull(),createdAt:text('created_at').notNull(),
},table=>[primaryKey({columns:[table.ownerId,table.kind,table.id,table.version]})]);

export const agentPresence=sqliteTable('cyber_agent_presence',{
  ownerId:text('owner_id').primaryKey(),
  tokenHash:text('token_hash').notNull(),
  state:text('state').notNull(),
  seenAt:text('seen_at').notNull(),
});

export const receiptChecks=sqliteTable('cyber_receipt_checks',{
  ownerId:text('owner_id').primaryKey(),
  nextCheckAt:integer('next_check_at').notNull(),
});

export const aiUsage=sqliteTable('cyber_ai_usage',{
 ownerId:text('owner_id').notNull(),day:text('day').notNull(),count:integer('count').notNull().default(0),
},table=>[primaryKey({columns:[table.ownerId,table.day]})]);

export const careerRecords=sqliteTable('cyber_career_records',{
 ownerId:text('owner_id').notNull(),kind:text('kind').notNull(),id:text('id').notNull(),version:integer('version').notNull(),payload:text('payload').notNull(),writeToken:text('write_token').notNull(),createdAt:text('created_at').notNull(),updatedAt:text('updated_at').notNull(),
},table=>[primaryKey({columns:[table.ownerId,table.kind,table.id]})]);
export const careerVersions=sqliteTable('cyber_career_versions',{
 ownerId:text('owner_id').notNull(),kind:text('kind').notNull(),id:text('id').notNull(),version:integer('version').notNull(),payload:text('payload').notNull(),createdAt:text('created_at').notNull(),
},table=>[primaryKey({columns:[table.ownerId,table.kind,table.id,table.version]})]);
export const careerUsage=sqliteTable('cyber_career_usage',{
 ownerId:text('owner_id').notNull(),kind:text('kind').notNull(),period:text('period').notNull(),count:integer('count').notNull(),
},table=>[primaryKey({columns:[table.ownerId,table.kind,table.period]})]);

export const applicationBrowserWindows=sqliteTable('cyber_application_browser_windows',{
 ownerId:text('owner_id').notNull(),requestId:text('request_id').notNull(),claimId:text('claim_id').notNull(),sessionId:text('session_id').notNull(),seenAt:integer('seen_at').notNull(),closed:integer('closed').notNull().default(0),openId:text('open_id'),openedId:text('opened_id'),error:text('error').notNull().default(''),
},table=>[primaryKey({columns:[table.ownerId,table.requestId]})]);

export const applicationMediaCleanup=sqliteTable('cyber_application_media_cleanup',{
 ownerId:text('owner_id').notNull(),requestId:text('request_id').notNull(),coverKey:text('cover_key'),createdAt:text('created_at').notNull(),
},table=>[primaryKey({columns:[table.ownerId,table.requestId]})]);

export const privateVideos=sqliteTable('cyber_private_videos',{
 ownerId:text('owner_id').notNull(),requestId:text('request_id').notNull(),title:text('title').notNull(),company:text('company').notNull(),lastClaim:text('last_claim'),claimAt:text('claim_at'),createdAt:text('created_at').notNull(),updatedAt:text('updated_at').notNull(),applicationDeleted:integer('application_deleted').notNull().default(0),state:text('state',{enum:['saved','deleting','deleted']}).notNull().default('saved'),
},table=>[primaryKey({columns:[table.ownerId,table.requestId]})]);
