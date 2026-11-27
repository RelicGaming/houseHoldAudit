/** The Admin screen's card for the home loan, its rates, and which offset goes with it. */
import { formatCents, formatDateAU, todayIn } from '@hha/shared';
import { accountLabel, type Account } from '../accounts-logic.js';
import { percentToBps } from '../forms.js';
import { loanRequest, rateText, type Loan } from '../loan-logic.js';
import { Button, Card, ErrorText, Field, Select } from '../ui.js';
import { useAction, useLoad, type Api } from '../use-load.js';
import { field, useSubmit } from '../use-submit.js';

function RateForm(props: { api: Api; loanId: string; onDone: () => void }) {
  const { error, busy, onSubmit } = useSubmit(async (form) => {
    const rateBps = percentToBps(field(form, 'rate'));
    if (rateBps === null) throw new Error('Give the rate as a percentage, like 6.14.');
    await props.api('POST', `/api/v1/loans/${props.loanId}/rates`, {
      effectiveDate: field(form, 'effectiveDate'),
      rateBps,
      note: field(form, 'note'),
    });
    form.reset();
    props.onDone();
  });
  return (
    <form onSubmit={onSubmit} className="flex flex-wrap items-end gap-3">
      <Field label="New rate (% p.a.)" name="rate" inputMode="decimal" required />
      <Field label="From" name="effectiveDate" type="date" defaultValue={todayIn()} required />
      <Field label="Note" name="note" maxLength={500} />
      <Button type="submit" disabled={busy}>
        Add rate
      </Button>
      <ErrorText>{error}</ErrorText>
    </form>
  );
}

export function Loans({ api }: { api: Api }) {
  // The accounts card on the same page can add accounts, so these are asked for each time.
  const accounts = useLoad<{ accounts: Account[] }>(api, '/api/v1/accounts');
  const loans = useLoad<{ loans: Loan[] }>(api, '/api/v1/loans');
  const reload = () => {
    accounts.reload();
    loans.reload();
  };
  const { error, act } = useAction(reload);
  const all = accounts.data?.accounts ?? [];
  const list = loans.data?.loans ?? [];
  const unset = all.filter(
    (a) => a.type === 'loan' && !a.archived && !list.some((l) => l.accountId === a.id),
  );
  const offsets = all.filter((a) => a.type === 'offset' && !a.archived);
  const add = useSubmit(async (form) => {
    const request = loanRequest({
      accountId: field(form, 'accountId'),
      lender: field(form, 'lender'),
      principal: field(form, 'principal'),
      settlementDate: field(form, 'settlementDate'),
      termYears: field(form, 'termYears'),
      repaymentType: field(form, 'repaymentType'),
      repaymentFrequency: field(form, 'repaymentFrequency'),
      repayment: field(form, 'repayment'),
    });
    if (!request.body) throw new Error(request.problem);
    await api('POST', '/api/v1/loans', request.body);
    form.reset();
    reload();
  });
  const nameOf = (accountId: string) => {
    const account = all.find((a) => a.id === accountId);
    return account ? accountLabel(account) : 'Loan';
  };

  return (
    <Card title="Home loan">
      <ErrorText>{loans.error ?? error}</ErrorText>
      <Button kind="quiet" onClick={reload}>
        Refresh accounts
      </Button>
      {list.map((loan) => (
        <div key={loan.id} className="my-3 space-y-2 text-sm">
          <p>
            <span className="font-medium">{nameOf(loan.accountId)}</span> · {loan.lender} ·{' '}
            {formatCents(loan.originalPrincipalCents)} on {formatDateAU(loan.settlementDate)} ·{' '}
            {loan.termMonths / 12} years · repaying {formatCents(loan.scheduledRepaymentCents)}
          </p>
          <ul className="text-xs text-slate-500">
            {loan.rates.map((r) => (
              <li key={r.id}>
                {rateText(r.rateBps)} from {formatDateAU(r.effectiveDate)}
                {r.note && ` (${r.note})`}
              </li>
            ))}
          </ul>
          <RateForm api={api} loanId={loan.id} onDone={reload} />
          {offsets.map((offset) => (
            <label key={offset.id} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={offset.linkedLoanId === loan.id}
                onChange={(e) =>
                  act(() =>
                    api('PATCH', `/api/v1/accounts/${offset.id}`, {
                      linkedLoanId: e.target.checked ? loan.id : null,
                    }),
                  )
                }
              />
              {accountLabel(offset)} offsets this loan
            </label>
          ))}
        </div>
      ))}
      {unset.length > 0 && (
        <form onSubmit={add.onSubmit} className="mt-3 grid max-w-2xl gap-3 sm:grid-cols-2">
          <Select label="Loan account" name="accountId">
            {unset.map((a) => (
              <option key={a.id} value={a.id}>
                {accountLabel(a)}
              </option>
            ))}
          </Select>
          <Field label="Lender" name="lender" required maxLength={100} />
          <Field label="Amount borrowed" name="principal" inputMode="decimal" required />
          <Field label="Settlement date" name="settlementDate" type="date" required />
          <Field label="Term (years)" name="termYears" inputMode="numeric" defaultValue="30" />
          <Field label="Scheduled repayment" name="repayment" inputMode="decimal" required />
          <Select label="Repayment type" name="repaymentType">
            <option value="principal_and_interest">Principal and interest</option>
            <option value="interest_only">Interest only</option>
          </Select>
          <Select label="Repaid every" name="repaymentFrequency" defaultValue="monthly">
            <option value="weekly">Week</option>
            <option value="fortnightly">Fortnight</option>
            <option value="monthly">Month</option>
          </Select>
          <div className="sm:col-span-2">
            <ErrorText>{add.error}</ErrorText>
            <Button type="submit" disabled={add.busy}>
              Set up loan
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}
