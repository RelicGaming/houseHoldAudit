/** Linking files to records. A link is marked as removed, never deleted. */
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { SignedInUser } from '../auth/sessions.js';
import type { Db, Tx } from '../db/client.js';
import type { Recorder } from '../db/ledger-tx.js';
import { attachmentLinks, attachments } from '../db/schema.js';

type Attachment = typeof attachments.$inferSelect;

export async function linkFile(
  tx: Tx,
  record: Recorder,
  actor: SignedInUser,
  file: Attachment,
  entryId: string,
): Promise<string> {
  const [link] = await tx
    .insert(attachmentLinks)
    .values({ attachmentId: file.id, financialEntryId: entryId, createdBy: actor.id })
    .returning();
  record({
    entity: { type: 'attachment', id: file.id },
    scope: { type: 'entry', id: entryId },
    action: 'attachment.linked',
    summary: `${actor.displayName} attached "${file.originalName}"`,
    diff: {
      before: null,
      after: { sha256: file.sha256, entry_id: entryId, link_id: link!.id },
    },
  });
  return link!.id;
}

/** The files currently linked to each of these entries. */
export async function filesOf(db: Db | Tx, entryIds: string[]) {
  if (entryIds.length === 0) return [];
  return db
    .select({
      file: attachments,
      linkId: attachmentLinks.id,
      entryId: attachmentLinks.financialEntryId,
    })
    .from(attachmentLinks)
    .innerJoin(attachments, eq(attachments.id, attachmentLinks.attachmentId))
    .where(
      and(inArray(attachmentLinks.financialEntryId, entryIds), isNull(attachmentLinks.unlinkedAt)),
    )
    .orderBy(asc(attachmentLinks.id));
}

/** A corrected entry keeps the receipts of the one it replaces. */
export async function carryFiles(
  tx: Tx,
  record: Recorder,
  actor: SignedInUser,
  fromEntryId: string,
  toEntryId: string,
): Promise<void> {
  for (const { file } of await filesOf(tx, [fromEntryId])) {
    await linkFile(tx, record, actor, file, toEntryId);
  }
}
