/**
 * What may appear in an audit diff (Audit Log Spec §3). The log can never be edited, so
 * each entity type names the fields it may record and everything else is left out.
 * Never list a secret here: password hashes, TOTP secrets, recovery codes, session tokens.
 */
import type { AuditDiff } from '@hha/shared';

export const DIFF_FIELDS: Record<string, readonly string[]> = {
  household: [
    'household_id',
    'app_version',
    'name',
    'currency',
    'timezone',
    'vote_rule',
    'revote_enabled',
    'revote_change_bps',
    'default_split_mode',
    'default_split_bps',
    'require_totp',
  ],
  user: ['username', 'display_name', 'role', 'status', 'is_voting_member'],
  account: [
    'name',
    'type',
    'owner_user_id',
    'institution',
    'last4',
    'opening_balance_cents',
    'opening_date',
    'linked_loan_id',
    'archived',
  ],
  category: ['name', 'applies_to', 'archived'],
  entry: [
    'entry_date',
    'account_id',
    'amount_cents',
    'kind',
    'paid_by_user_id',
    'reverses_entry_id',
    'replaces_entry_id',
    'payee',
    'description',
    'category_id',
    'splits',
    'bill_instance_id',
    'project_id',
  ],
  bill: [
    'name',
    'payee',
    'category_id',
    'default_account_id',
    'frequency',
    'anchor_date',
    'expected_amount_cents',
    'split_mode',
    'custom_split_bps',
    'remind_days_before',
    'active',
  ],
  bill_instance: ['bill_id', 'due_date', 'amount_due_cents', 'status', 'skip_reason', 'paid_cents'],
  bill_schedule: ['instances'],
  mortgage_entry: [
    'entry_date',
    'account_id',
    'amount_cents',
    'kind',
    'transfer_group_id',
    'principal_cents',
    'interest_cents',
    'paid_by_user_id',
    'financial_entry_id',
    'reverses_entry_id',
    'replaces_entry_id',
    'description',
  ],
  attachment: ['sha256', 'original_name', 'mime_type', 'size_bytes', 'entry_id', 'link_id'],
  loan: [
    'account_id',
    'lender',
    'original_principal_cents',
    'settlement_date',
    'term_months',
    'repayment_type',
    'repayment_frequency',
    'scheduled_repayment_cents',
    'effective_date',
    'rate_bps',
    'note',
  ],
  account_statement: ['account_id', 'statement_date', 'balance_cents'],
  note: ['kind', 'body', 'parent_note_id', 'resolution', 'retracted'],
  project: [
    'title',
    'category_id',
    'status',
    'description',
    'estimated_cost_cents',
    'target_start',
    'target_end',
    'priority',
    'owner_user_id',
    'voting_round',
    'vote_closes_at',
  ],
  vote: ['user_id', 'voting_round', 'choice', 'rationale'],
  task: [
    'title',
    'details',
    'assignee_user_id',
    'due_date',
    'estimated_cost_cents',
    'done',
    'removed',
  ],
  task_order: ['task_ids'],
  // Never the topic, token or webhook id.
  notification_channel: ['type', 'name', 'user_id', 'enabled', 'target'],
  // One field per event, each saying where that person gets it.
  notification_prefs: [
    'vote_needed',
    'vote_decided',
    'bill_due',
    'bill_overdue',
    'note_question',
    'note_change_request',
    'chain_verify_failed',
  ],
  // Downloads and checks of the log itself.
  audit: [
    'format',
    'from_seq',
    'to_seq',
    'filter',
    'head_seq',
    'head_hash',
    'ok',
    'checked',
    'first_problem_seq',
    'first_problem_code',
  ],
};

export function allowedDiff(entityType: string, diff: AuditDiff): AuditDiff {
  const allowed = DIFF_FIELDS[entityType];
  if (!allowed) throw new Error(`no diff allow-list for entity type "${entityType}"`);
  const pick = (side: AuditDiff['before']) =>
    side && Object.fromEntries(Object.entries(side).filter(([field]) => allowed.includes(field)));
  return { before: pick(diff.before), after: pick(diff.after) };
}
