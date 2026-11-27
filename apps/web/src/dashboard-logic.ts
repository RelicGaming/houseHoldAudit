/** What the home screen says, kept apart from the markup. */
import { formatCents, formatDateAU, formatDateTimeAU } from '@hha/shared';

export interface Dashboard {
  today: string;
  votes: {
    projectId: string;
    title: string;
    estimatedCostCents: number | null;
    closesAt: string | null;
  }[];
  bills: {
    instanceId: string;
    name: string;
    dueDate: string;
    remainingCents: number;
    overdue: boolean;
  }[];
  money: {
    cashCents: number | null;
    mortgage: { loanCents: number; offsetCents: number; netCents: number } | null;
  };
  transfers: { fromName: string; toName: string; amountCents: number }[];
  activity: { seq: number; occurredAt: string; actorUsername: string; summary: string }[];
  chain: { ok: boolean | null; checkedAt: string | null; problemSeq: number | null };
}

export function voteLine(
  vote: Pick<Dashboard['votes'][number], 'estimatedCostCents' | 'closesAt'>,
  timeZone: string,
): string {
  const parts = [
    ...(vote.estimatedCostCents === null
      ? []
      : [`Estimate ${formatCents(vote.estimatedCostCents)}`]),
    vote.closesAt ? `closes ${formatDateTimeAU(vote.closesAt, timeZone)}` : 'no closing date',
  ];
  const line = parts.join(' · ');
  return line.charAt(0).toUpperCase() + line.slice(1);
}

export function billLine(
  bill: Pick<Dashboard['bills'][number], 'remainingCents' | 'dueDate' | 'overdue'>,
): string {
  const when = bill.overdue ? 'overdue since' : 'due';
  return `${formatCents(bill.remainingCents)} ${when} ${formatDateAU(bill.dueDate)}`;
}

export function moneyRows(money: Dashboard['money']): [string, string][] {
  const rows: [string, number][] = [];
  if (money.cashCents !== null) rows.push(['Joint cash', money.cashCents]);
  if (money.mortgage) {
    rows.push(
      ['Loan', money.mortgage.loanCents],
      ['Offset', money.mortgage.offsetCents],
      ['Interest-bearing', money.mortgage.netCents],
    );
  }
  return rows.map(([label, cents]) => [label, formatCents(cents)]);
}

export function chainLine(chain: Dashboard['chain'], timeZone: string): string {
  if (chain.ok === null || !chain.checkedAt) return 'Not checked yet';
  const when = formatDateTimeAU(chain.checkedAt, timeZone);
  if (chain.ok) return `Checked out in full on ${when}`;
  const where = chain.problemSeq ? ` from entry #${chain.problemSeq}` : '';
  return `Does not check out${where} (checked ${when})`;
}
