/** Creates the one household and its first members, with their audit events. */
import { sql } from 'drizzle-orm';
import { appendAudit, SYSTEM_ACTOR } from '../audit/append.js';
import type { Tx } from '../db/client.js';
import { household, users } from '../db/schema.js';
import { APP_VERSION } from '../version.js';

export interface NewMember {
  username: string;
  displayName: string;
  role: 'admin' | 'member';
  passwordHash: string;
}

export interface NewHousehold {
  name: string;
  members: readonly NewMember[];
  /** Who the events are recorded as: the system, or the first member (who is setting up). */
  recordedAs: 'system' | 'first-member';
  /** How it came about, shown in the summaries. */
  via: string;
}

export async function createHousehold(tx: Tx, input: NewHousehold): Promise<string> {
  const [h] = await tx.insert(household).values({ name: input.name }).returning();
  if (!h) throw new Error('household insert returned nothing');

  const created: (NewMember & { id: string })[] = [];
  for (const member of input.members) {
    const [u] = await tx.insert(users).values(member).returning({ id: users.id });
    if (!u) throw new Error('user insert returned nothing');
    created.push({ ...member, id: u.id });
  }

  const first = created[0];
  const actor =
    input.recordedAs === 'first-member' && first
      ? { id: first.id, username: first.username }
      : SYSTEM_ACTOR;

  const [head] = (await tx.execute(sql`SELECT seq::text AS seq FROM audit_head`)) as unknown as {
    seq: string;
  }[];
  if (head?.seq === '0') {
    await appendAudit(tx, {
      actor: SYSTEM_ACTOR,
      entity: { type: 'household', id: h.id },
      action: 'system.chain_initialized',
      summary: 'Audit chain started',
      diff: { before: null, after: { household_id: h.id, app_version: APP_VERSION } },
    });
  }
  await appendAudit(tx, {
    actor,
    entity: { type: 'household', id: h.id },
    action: 'household.created',
    summary: `Household "${h.name}" created (${input.via})`,
    diff: {
      before: null,
      after: {
        name: h.name,
        currency: h.currency,
        timezone: h.timezone,
        vote_rule: h.voteRule,
        revote_enabled: h.revoteEnabled,
        revote_change_bps: h.revoteChangeBps,
        default_split_mode: h.defaultSplitMode,
      },
    },
  });
  for (const m of created) {
    await appendAudit(tx, {
      actor,
      entity: { type: 'user', id: m.id },
      action: 'user.created',
      summary: `${m.displayName} (${m.username}) added as ${m.role} (${input.via})`,
      diff: {
        before: null,
        after: {
          username: m.username,
          display_name: m.displayName,
          role: m.role,
          status: 'active',
          is_voting_member: true,
        },
      },
    });
  }
  return h.id;
}
