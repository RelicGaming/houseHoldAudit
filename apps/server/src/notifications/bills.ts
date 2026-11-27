/** Reminders about bills. Run daily; each due date is mentioned once, and once more if late. */
import { formatCents, formatDateAU } from '@hha/shared';
import { listInstances } from '../bills/list.js';
import type { Db } from '../db/client.js';
import { notify } from './notify.js';

export async function notifyBills(db: Db, today: string): Promise<number> {
  let sent = 0;
  for (const bill of await listInstances(db, today, { status: 'open' })) {
    if (!bill.overdue && !bill.dueSoon) continue;
    const owed = formatCents(bill.amountDueCents - bill.paidCents);
    const event = bill.overdue ? 'bill_overdue' : 'bill_due';
    sent += await notify(db, {
      event,
      title: bill.overdue
        ? `${bill.name} is overdue`
        : `${bill.name} is due ${formatDateAU(bill.dueDate)}`,
      body: bill.overdue ? `${owed} was due ${formatDateAU(bill.dueDate)}` : `${owed} to pay`,
      link: '/bills',
      key: `${event}:${bill.id}`,
    });
  }
  return sent;
}
