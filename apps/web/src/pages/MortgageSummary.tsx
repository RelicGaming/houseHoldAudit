/** Loan, offset and net balances, and how the ledger compares with real statements. */
import { useState } from 'react';
import { formatCents, formatDateAU, todayIn } from '@hha/shared';
import { accountLabel, type Account } from '../accounts-logic.js';
import {
  driftText,
  rateText,
  statementRequest,
  type Balance,
  type MortgageSummary as Summary,
} from '../loan-logic.js';
import { Button, Card, ErrorText, Field } from '../ui.js';
import { useAction, useLoad, type Api } from '../use-load.js';
import { field, useSubmit } from '../use-submit.js';

function Figure({ label, cents }: { label: string; cents: number }) {
  return (
    <div>
      <p className="text-xs text-muted">{label}</p>
      <p className="text-xl font-semibold tabular-nums">{formatCents(cents)}</p>
    </div>
  );
}

function Statement(props: { api: Api; accountId: string; onDone: () => void }) {
  const { error, busy, onSubmit } = useSubmit(async (form) => {
    const request = statementRequest(field(form, 'statementDate'), field(form, 'balance'));
    if (!request.body) throw new Error(request.problem);
    await props.api('POST', `/api/v1/accounts/${props.accountId}/statements`, request.body);
    props.onDone();
  });
  return (
    <form onSubmit={onSubmit} className="flex flex-wrap items-end gap-3">
      <Field
        label="Statement date"
        name="statementDate"
        type="date"
        defaultValue={todayIn()}
        required
      />
      <Field label="Balance on it" name="balance" inputMode="decimal" required />
      <Button type="submit" disabled={busy}>
        Save
      </Button>
      <ErrorText>{error}</ErrorText>
    </form>
  );
}

export function MortgageSummary(props: {
  api: Api;
  accounts: Account[];
  /** Changes when movements do, so the figures are fetched again. */
  version: string;
}) {
  const { api, accounts } = props;
  const summary = useLoad<Summary>(api, `/api/v1/mortgage/summary?v=${props.version}`);
  const balances = useLoad<{ balances: Balance[] }>(
    api,
    `/api/v1/accounts/balances?v=${props.version}`,
  );
  const reload = () => {
    summary.reload();
    balances.reload();
  };
  const { error, act } = useAction(reload);
  const [entering, setEntering] = useState<string | null>(null);
  const totals = summary.data?.totals;

  return (
    <>
      <Card title="Where it stands">
        <ErrorText>{summary.error}</ErrorText>
        {totals && (
          <div className="grid gap-3 sm:grid-cols-3">
            <Figure label="Home loan" cents={totals.loanCents} />
            <Figure label="Offset" cents={totals.offsetCents} />
            <Figure label="Interest is charged on" cents={totals.netCents} />
          </div>
        )}
        <ul className="mt-3 space-y-2 text-sm">
          {summary.data?.loans.map((loan) => (
            <li key={loan.accountId}>
              <span className="font-medium">{loan.name}</span> · {rateText(loan.rateBps)}
              {loan.estimatedInterestCents !== null && (
                <span className="block text-xs text-muted">
                  About {formatCents(loan.estimatedInterestCents)} interest this month; the offset
                  saves about {formatCents(loan.savedByOffsetCents ?? 0)}. An estimate: the lender’s
                  statement is what counts.
                </span>
              )}
            </li>
          ))}
        </ul>
      </Card>
      <Card title="Balances and statements">
        <ErrorText>{balances.error ?? error}</ErrorText>
        {balances.data?.balances.length === 0 && (
          <p className="text-sm text-muted">No accounts to show yet.</p>
        )}
        <ul className="divide-y divide-slate-200 dark:divide-slate-800">
          {balances.data?.balances.map((b) => {
            const account = accounts.find((a) => a.id === b.accountId);
            return (
              <li key={b.accountId} className="space-y-2 py-3 text-sm">
                <div className="flex justify-between gap-3">
                  <span>
                    <span className="font-medium">{account ? accountLabel(account) : '…'}</span>
                    <span className="block text-xs text-muted">
                      {b.statement
                        ? `Statement of ${formatDateAU(b.statement.statementDate)}: ${formatCents(b.statement.balanceCents)} · ${driftText(b.statement.driftCents)}`
                        : 'No statement entered'}
                    </span>
                  </span>
                  <span className="tabular-nums">{formatCents(b.balanceCents)}</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    kind="quiet"
                    onClick={() => setEntering(entering === b.accountId ? null : b.accountId)}
                  >
                    Enter a statement balance
                  </Button>
                  {b.statement && b.statement.driftCents !== 0 && (
                    <Button
                      kind="quiet"
                      onClick={() => {
                        const { id, driftCents } = b.statement!;
                        const ask = `Add an adjustment of ${formatCents(driftCents)}? It stays in the ledger.`;
                        if (window.confirm(ask)) {
                          act(() => api('POST', `/api/v1/statements/${id}/adjust`));
                        }
                      }}
                    >
                      Adjust to match
                    </Button>
                  )}
                </div>
                {entering === b.accountId && (
                  <Statement
                    api={api}
                    accountId={b.accountId}
                    onDone={() => {
                      setEntering(null);
                      reload();
                    }}
                  />
                )}
              </li>
            );
          })}
        </ul>
      </Card>
    </>
  );
}
