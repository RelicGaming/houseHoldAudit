/** Taking a project for a change, and the one thing that stops any change. */
import { eq } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { projects } from '../db/schema.js';
import { Refused } from '../http/errors.js';
import type { ProjectRow } from './view.js';

/** Locks a project so two people changing it take turns. */
export async function lockProject(tx: Tx, id: string): Promise<ProjectRow> {
  const [row] = await tx.select().from(projects).where(eq(projects.id, id)).for('no key update');
  if (!row) throw new Refused(404, 'not_found', 'No such project.');
  return row;
}

export function checkNotArchived(project: ProjectRow) {
  if (project.status === 'archived') {
    throw new Refused(409, 'archived', 'That project is archived.');
  }
}
