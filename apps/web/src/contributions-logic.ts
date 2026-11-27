/** What the contributions screen works out, kept apart from the markup. */
import { formatCents } from '@hha/shared';

export interface Contributions {
  members: {
    userId: string;
    paidCents: number;
    putInCents: number;
    shareCents: number;
    netCents: number;
    balanceCents: number;
  }[];
  transfers: { fromUserId: string; toUserId: string; amountCents: number }[];
}

export function contributionsUrl(from: string, to: string): string {
  const query = new URLSearchParams([
    ...(from ? [['from', from]] : []),
    ...(to ? [['to', to]] : []),
  ]).toString();
  return query ? `/api/v1/contributions?${query}` : '/api/v1/contributions';
}

export const transferText = (
  transfer: Contributions['transfers'][number],
  name: (id: string) => string,
): string =>
  `${name(transfer.fromUserId)} pays ${name(transfer.toUserId)} ${formatCents(transfer.amountCents)}`;

export function balanceText(cents: number): string {
  if (cents === 0) return 'Square';
  return `${cents > 0 ? 'Is owed' : 'Owes'} ${formatCents(Math.abs(cents))}`;
}
