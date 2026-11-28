/** The estimated repayments on a listing, with figures that can be changed. */
import { useState } from 'react';
import type { Listing } from '../listings-logic.js';
import {
  bodyCorpTotal,
  estimate,
  PERIOD_LABELS,
  startingFigures,
  type Figures,
} from '../repayment-logic.js';
import { Card, Field, Select } from '../ui.js';

export function PeriodSelect(props: { value: string; onChange: (period: string) => void }) {
  return (
    <Select label="Pay" value={props.value} onChange={(e) => props.onChange(e.target.value)}>
      {Object.entries(PERIOD_LABELS).map(([value, { choice }]) => (
        <option key={value} value={value}>
          {choice}
        </option>
      ))}
    </Select>
  );
}

export function Repayments(props: {
  priceCents: number | null;
  rateBps: number | null;
  fee: Pick<Listing, 'bodyCorpCents' | 'bodyCorpPeriod'>;
}) {
  const [figures, setFigures] = useState(() => startingFigures(props.priceCents, props.rateBps));
  const result = estimate(figures);
  const withFee =
    'problem' in result ? null : bodyCorpTotal(result.cents, props.fee, result.period);
  const input = (name: keyof Figures, label: string) => (
    <Field
      label={label}
      inputMode="decimal"
      value={figures[name]}
      onChange={(e) => setFigures({ ...figures, [name]: e.target.value })}
    />
  );
  return (
    <Card title="Estimated repayments">
      <div className="grid gap-3 sm:grid-cols-5">
        {input('price', 'Price ($)')}
        {input('deposit', 'Deposit ($)')}
        {input('rate', 'Interest (% a year)')}
        {input('years', 'Years')}
        <PeriodSelect
          value={figures.period}
          onChange={(period) => setFigures({ ...figures, period })}
        />
      </div>
      <div aria-live="polite" className="mt-4">
        {'problem' in result ? (
          <p className="text-sm">{result.problem}</p>
        ) : (
          <>
            <p className="text-2xl font-semibold tabular-nums">{result.repayment}</p>
            {withFee && <p className="font-medium tabular-nums">{withFee}</p>}
            <p className="text-sm">{result.borrowing}</p>
            <p className="text-sm">{result.interest}</p>
          </>
        )}
      </div>
      <p className="mt-3 text-xs text-muted">
        An estimate for a principal-and-interest loan at one rate throughout. Stamp duty, fees and
        mortgage insurance are not included.
      </p>
    </Card>
  );
}
