/**
 * Drizzle table definitions for typed queries. The source of truth for the database is the
 * hand-written SQL in ../../migrations; keep these in step with it (a test checks the columns).
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  char,
  customType,
  date,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

const citext = customType<{ data: string }>({ dataType: () => 'citext' });
const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });
const inet = customType<{ data: string }>({ dataType: () => 'inet' });

const ts = (name: string) => timestamp(name, { precision: 3, withTimezone: true, mode: 'date' });
const id = () =>
  uuid('id')
    .primaryKey()
    .default(sql`uuidv7()`);

export const household = pgTable('household', {
  id: id(),
  singleton: boolean('singleton').notNull().default(true),
  name: text('name').notNull(),
  currency: char('currency', { length: 3 }).notNull().default('AUD'),
  timezone: text('timezone').notNull().default('Australia/Brisbane'),
  voteRule: text('vote_rule').notNull().default('unanimous'),
  revoteEnabled: boolean('revote_enabled').notNull().default(true),
  revoteChangeBps: integer('revote_change_bps').notNull().default(1000),
  defaultSplitMode: text('default_split_mode').notNull().default('equal'),
  defaultSplitBps: jsonb('default_split_bps'),
  requireTotp: boolean('require_totp').notNull().default(false),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const users = pgTable('users', {
  id: id(),
  username: citext('username').notNull().unique(),
  displayName: text('display_name').notNull(),
  role: text('role').notNull().default('member'),
  status: text('status').notNull().default('active'),
  isVotingMember: boolean('is_voting_member').notNull().default(true),
  passwordHash: text('password_hash').notNull(),
  passwordChangedAt: ts('password_changed_at').notNull().defaultNow(),
  totpSecretEnc: bytea('totp_secret_enc'),
  totpEnabledAt: ts('totp_enabled_at'),
  totpLastStep: bigint('totp_last_step', { mode: 'number' }),
  failedLogins: integer('failed_logins').notNull().default(0),
  lockedUntil: ts('locked_until'),
  lastLoginAt: ts('last_login_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
});

export const sessions = pgTable('sessions', {
  id: id(),
  tokenHash: bytea('token_hash').notNull().unique(),
  userId: uuid('user_id').notNull(),
  createdAt: ts('created_at').notNull(),
  lastSeenAt: ts('last_seen_at').notNull(),
  expiresAt: ts('expires_at').notNull(),
  revokedAt: ts('revoked_at'),
  mfaPassed: boolean('mfa_passed').notNull(),
  viaSso: boolean('via_sso').notNull().default(false),
  ip: inet('ip'),
  userAgent: text('user_agent'),
});

export const totpRecoveryCodes = pgTable('totp_recovery_codes', {
  id: id(),
  userId: uuid('user_id').notNull(),
  codeHash: text('code_hash').notNull(),
  createdAt: ts('created_at').notNull(),
  usedAt: ts('used_at'),
});

export const auditHead = pgTable('audit_head', {
  id: smallint('id').primaryKey(),
  seq: bigint('seq', { mode: 'number' }).notNull(),
  entryHash: char('entry_hash', { length: 64 }).notNull(),
  occurredAt: ts('occurred_at'),
});

export const auditLog = pgTable('audit_log', {
  seq: bigint('seq', { mode: 'number' }).primaryKey(),
  occurredAt: ts('occurred_at').notNull(),
  actorUserId: uuid('actor_user_id'),
  actorUsername: text('actor_username').notNull(),
  entityType: text('entity_type').notNull(),
  entityId: text('entity_id').notNull(),
  scopeType: text('scope_type'),
  scopeId: text('scope_id'),
  action: text('action').notNull(),
  summary: text('summary').notNull(),
  diff: jsonb('diff').notNull(),
  meta: jsonb('meta'),
  prevHash: char('prev_hash', { length: 64 }).notNull(),
  entryHash: char('entry_hash', { length: 64 }).notNull().unique(),
  canonical: text('canonical').notNull(),
  hashVersion: smallint('hash_version').notNull(),
});

const cents = (name: string) => bigint(name, { mode: 'number' });
/** A calendar day, kept as 'YYYY-MM-DD' text. */
const day = (name: string) => date(name, { mode: 'string' });
const stamps = {
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
};

export const accounts = pgTable('accounts', {
  id: id(),
  name: text('name').notNull(),
  type: text('type').notNull(),
  ownerUserId: uuid('owner_user_id'),
  institution: text('institution'),
  last4: text('last4'),
  openingBalanceCents: cents('opening_balance_cents').notNull().default(0),
  openingDate: day('opening_date').notNull(),
  tracksBalance: boolean('tracks_balance').notNull(),
  linkedLoanId: uuid('linked_loan_id'),
  archivedAt: ts('archived_at'),
  ...stamps,
});

export const categories = pgTable('categories', {
  id: id(),
  name: text('name').notNull(),
  appliesTo: text('applies_to').notNull(),
  parentId: uuid('parent_id'),
  archivedAt: ts('archived_at'),
  ...stamps,
});

export const financialEntries = pgTable('financial_entries', {
  id: id(),
  entryDate: day('entry_date').notNull(),
  accountId: uuid('account_id').notNull(),
  amountCents: cents('amount_cents').notNull(),
  kind: text('kind').notNull(),
  paidByUserId: uuid('paid_by_user_id'),
  reversesEntryId: uuid('reverses_entry_id'),
  replacesEntryId: uuid('replaces_entry_id'),
  payee: text('payee').notNull().default(''),
  description: text('description').notNull().default(''),
  categoryId: uuid('category_id'),
  billInstanceId: uuid('bill_instance_id'),
  projectId: uuid('project_id'),
  ...stamps,
});

export const entrySplits = pgTable('entry_splits', {
  entryId: uuid('entry_id').notNull(),
  userId: uuid('user_id').notNull(),
  shareCents: cents('share_cents').notNull(),
});

export const mortgageOffsetEntries = pgTable('mortgage_offset_entries', {
  id: id(),
  entryDate: day('entry_date').notNull(),
  accountId: uuid('account_id').notNull(),
  amountCents: cents('amount_cents').notNull(),
  kind: text('kind').notNull(),
  transferGroupId: uuid('transfer_group_id'),
  principalCents: cents('principal_cents'),
  interestCents: cents('interest_cents'),
  paidByUserId: uuid('paid_by_user_id'),
  financialEntryId: uuid('financial_entry_id'),
  reversesEntryId: uuid('reverses_entry_id'),
  replacesEntryId: uuid('replaces_entry_id'),
  description: text('description').notNull().default(''),
  ...stamps,
});

export const attachments = pgTable('attachments', {
  id: id(),
  sha256: char('sha256', { length: 64 }).notNull().unique(),
  originalName: text('original_name').notNull(),
  mimeType: text('mime_type').notNull(),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  storageKey: text('storage_key').notNull(),
  uploadedBy: uuid('uploaded_by').notNull(),
  uploadedAt: ts('uploaded_at').notNull().defaultNow(),
});

export const attachmentLinks = pgTable('attachment_links', {
  id: id(),
  attachmentId: uuid('attachment_id').notNull(),
  financialEntryId: uuid('financial_entry_id').notNull(),
  createdBy: uuid('created_by').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  unlinkedAt: ts('unlinked_at'),
  unlinkedBy: uuid('unlinked_by'),
});

export const bills = pgTable('bills', {
  id: id(),
  name: text('name').notNull(),
  payee: text('payee').notNull().default(''),
  categoryId: uuid('category_id'),
  defaultAccountId: uuid('default_account_id'),
  frequency: text('frequency').notNull(),
  anchorDate: day('anchor_date').notNull(),
  expectedAmountCents: cents('expected_amount_cents').notNull(),
  splitMode: text('split_mode').notNull().default('household_default'),
  customSplitBps: jsonb('custom_split_bps').$type<Record<string, number>>(),
  remindDaysBefore: integer('remind_days_before').notNull().default(7),
  active: boolean('active').notNull().default(true),
  ...stamps,
});

export const billInstances = pgTable('bill_instances', {
  id: id(),
  billId: uuid('bill_id').notNull(),
  dueDate: day('due_date').notNull(),
  amountDueCents: cents('amount_due_cents').notNull(),
  status: text('status').notNull().default('upcoming'),
  skipReason: text('skip_reason'),
  ...stamps,
});

export const loans = pgTable('loans', {
  id: id(),
  accountId: uuid('account_id').notNull().unique(),
  lender: text('lender').notNull(),
  originalPrincipalCents: cents('original_principal_cents').notNull(),
  settlementDate: day('settlement_date').notNull(),
  termMonths: integer('term_months').notNull(),
  repaymentType: text('repayment_type').notNull(),
  repaymentFrequency: text('repayment_frequency').notNull(),
  scheduledRepaymentCents: cents('scheduled_repayment_cents').notNull(),
  ...stamps,
});

export const loanRates = pgTable('loan_rates', {
  id: id(),
  loanId: uuid('loan_id').notNull(),
  effectiveDate: day('effective_date').notNull(),
  rateBps: integer('rate_bps').notNull(),
  note: text('note').notNull().default(''),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});

export const accountStatements = pgTable('account_statements', {
  id: id(),
  accountId: uuid('account_id').notNull(),
  statementDate: day('statement_date').notNull(),
  balanceCents: cents('balance_cents').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});

export const notes = pgTable('notes', {
  id: id(),
  parentNoteId: uuid('parent_note_id'),
  financialEntryId: uuid('financial_entry_id'),
  billId: uuid('bill_id'),
  projectId: uuid('project_id'),
  projectTaskId: uuid('project_task_id'),
  authorUserId: uuid('author_user_id').notNull(),
  kind: text('kind').notNull(),
  bodyMd: text('body_md').notNull(),
  resolution: text('resolution'),
  resolvedBy: uuid('resolved_by'),
  resolvedAt: ts('resolved_at'),
  editedAt: ts('edited_at'),
  retractedAt: ts('retracted_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const projects = pgTable('projects', {
  id: id(),
  title: text('title').notNull(),
  categoryId: uuid('category_id'),
  status: text('status').notNull().default('draft'),
  descriptionMd: text('description_md').notNull().default(''),
  estimatedCostCents: cents('estimated_cost_cents'),
  targetStart: day('target_start'),
  targetEnd: day('target_end'),
  priority: text('priority').notNull().default('normal'),
  ownerUserId: uuid('owner_user_id').notNull(),
  votingRound: integer('voting_round').notNull().default(0),
  voteOpenedAt: ts('vote_opened_at'),
  voteClosesAt: ts('vote_closes_at'),
  votedEstimateCents: cents('voted_estimate_cents'),
  decidedAt: ts('decided_at'),
  archivedAt: ts('archived_at'),
  ...stamps,
});

export const projectTasks = pgTable('project_tasks', {
  id: id(),
  projectId: uuid('project_id').notNull(),
  position: integer('position').notNull(),
  title: text('title').notNull(),
  details: text('details').notNull().default(''),
  assigneeUserId: uuid('assignee_user_id'),
  dueDate: day('due_date'),
  estimatedCostCents: cents('estimated_cost_cents'),
  doneAt: ts('done_at'),
  doneBy: uuid('done_by'),
  removedAt: ts('removed_at'),
  ...stamps,
});

export const votes = pgTable('votes', {
  id: id(),
  projectId: uuid('project_id').notNull(),
  votingRound: integer('voting_round').notNull(),
  userId: uuid('user_id').notNull(),
  choice: text('choice').notNull(),
  rationale: text('rationale'),
  castAt: ts('cast_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const notifications = pgTable('notifications', {
  id: id(),
  userId: uuid('user_id').notNull(),
  event: text('event').notNull(),
  title: text('title').notNull(),
  body: text('body').notNull().default(''),
  link: text('link').notNull(),
  dedupeKey: text('dedupe_key').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  readAt: ts('read_at'),
  inApp: boolean('in_app').notNull().default(true),
});

export const notificationChannels = pgTable('notification_channels', {
  id: id(),
  type: text('type').notNull(),
  name: text('name').notNull(),
  configEnc: bytea('config_enc').notNull(),
  userId: uuid('user_id'),
  enabled: boolean('enabled').notNull().default(true),
  removedAt: ts('removed_at'),
  ...stamps,
});

export const notificationPrefs = pgTable(
  'notification_prefs',
  {
    userId: uuid('user_id').notNull(),
    event: text('event').notNull(),
    inApp: boolean('in_app').notNull(),
    ntfy: boolean('ntfy').notNull(),
    homeAssistant: boolean('home_assistant').notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.event] })],
);

export const notificationDeliveries = pgTable('notification_deliveries', {
  id: id(),
  notificationId: uuid('notification_id').notNull(),
  channelId: uuid('channel_id').notNull(),
  dedupeKey: text('dedupe_key').notNull(),
  status: text('status').notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  lastError: text('last_error'),
  nextAttemptAt: ts('next_attempt_at').notNull().defaultNow(),
  sentAt: ts('sent_at'),
});

export const listings = pgTable('listings', {
  id: id(),
  url: text('url').notNull().default(''),
  address: text('address').notNull(),
  priceText: text('price_text').notNull().default(''),
  priceCents: cents('price_cents'),
  bedrooms: integer('bedrooms'),
  bathrooms: integer('bathrooms'),
  carSpaces: integer('car_spaces'),
  landSizeM2: integer('land_size_m2'),
  propertyType: text('property_type').notNull().default(''),
  description: text('description').notNull().default(''),
  features: text('features').array().notNull().default([]),
  photos: text('photos').array().notNull().default([]),
  agent: text('agent').notNull().default(''),
  inspections: text('inspections').notNull().default(''),
  status: text('status').notNull().default('considering'),
  ...stamps,
  pageText: text('page_text').notNull().default(''),
  bodyCorpCents: cents('body_corp_cents'),
  bodyCorpPeriod: text('body_corp_period').notNull().default('quarterly'),
  bodyCorpText: text('body_corp_text').notNull().default(''),
});

export const userIdentities = pgTable('user_identities', {
  id: id(),
  userId: uuid('user_id').notNull(),
  issuer: text('issuer').notNull(),
  subject: text('subject').notNull(),
  email: text('email').notNull().default(''),
  linkedAt: ts('linked_at').notNull().defaultNow(),
  lastLoginAt: ts('last_login_at'),
});
