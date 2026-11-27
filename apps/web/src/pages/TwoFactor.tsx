import { useState } from 'react';
import type { createApi } from '../api.js';
import { groupSecret } from '../forms.js';
import { qrDrawing } from '../qr.js';
import { Button, Card, ErrorText, Field } from '../ui.js';
import { field, useSubmit } from '../use-submit.js';

type Api = ReturnType<typeof createApi>;

type Step =
  | { name: 'start' }
  | { name: 'confirm'; secret: string; otpauthUri: string }
  | { name: 'codes'; codes: string[] };

function QrCode({ text }: { text: string }) {
  const { size, path } = qrDrawing(text);
  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      className="h-52 w-52"
      role="img"
      aria-label="QR code to scan with your authenticator app"
      shapeRendering="crispEdges"
    >
      {/* Dark on white whatever the theme: that is what scanners read. */}
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}

/** Turn two-factor on or off. `onChange` runs once the person has finished. */
export function TwoFactor(props: { api: Api; enabled: boolean; onChange: () => void }) {
  const { api, enabled, onChange } = props;
  const [step, setStep] = useState<Step>({ name: 'start' });

  const start = useSubmit(async (form) => {
    const res = await api<{ secret: string; otpauthUri: string }>(
      'POST',
      '/api/v1/auth/totp/setup',
      { password: field(form, 'password') },
    );
    setStep({ name: 'confirm', ...res });
  });
  const confirm = useSubmit(async (form) => {
    const { recoveryCodes } = await api<{ recoveryCodes: string[] }>(
      'POST',
      '/api/v1/auth/totp/enable',
      { code: field(form, 'code') },
    );
    setStep({ name: 'codes', codes: recoveryCodes });
  });
  const disable = useSubmit(async (form) => {
    await api('POST', '/api/v1/auth/totp/disable', {
      password: field(form, 'password'),
      code: field(form, 'code'),
    });
    form.reset();
    onChange();
  });

  const password = (
    <Field
      label="Your password"
      name="password"
      type="password"
      autoComplete="current-password"
      required
    />
  );
  const code = (
    <Field
      label="Six-digit code"
      name="code"
      inputMode="numeric"
      autoComplete="one-time-code"
      required
    />
  );

  if (step.name === 'codes') {
    return (
      <Card title="Two-factor sign-in is on">
        <p className="text-sm">
          Save these recovery codes somewhere safe. Each works once if you lose your authenticator.
          They are not shown again.
        </p>
        <ul className="my-3 grid grid-cols-2 gap-1 font-mono text-sm">
          {step.codes.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        <Button
          onClick={() => {
            setStep({ name: 'start' });
            onChange();
          }}
        >
          I have saved them
        </Button>
      </Card>
    );
  }

  return (
    <Card title="Two-factor sign-in">
      {step.name === 'confirm' ? (
        <form onSubmit={confirm.onSubmit} className="max-w-sm space-y-3">
          <p className="text-sm">
            Scan this with your authenticator app, then enter the code it shows. On a phone you can{' '}
            <a className="underline" href={step.otpauthUri}>
              open it in the app
            </a>{' '}
            instead.
          </p>
          <QrCode text={step.otpauthUri} />
          <p className="text-xs text-slate-500">Or type the key in by hand:</p>
          <p className="font-mono text-base break-all">{groupSecret(step.secret)}</p>
          {code}
          <ErrorText>{confirm.error}</ErrorText>
          <Button type="submit" disabled={confirm.busy}>
            Turn on
          </Button>
        </form>
      ) : enabled ? (
        <form onSubmit={disable.onSubmit} className="max-w-sm space-y-3">
          <p className="text-sm">On. To turn it off, confirm your password and a code.</p>
          {password}
          {code}
          <ErrorText>{disable.error}</ErrorText>
          <Button type="submit" kind="quiet" disabled={disable.busy}>
            Turn off
          </Button>
        </form>
      ) : (
        <form onSubmit={start.onSubmit} className="max-w-sm space-y-3">
          <p className="text-sm">Ask for a code from your phone as well as your password.</p>
          {password}
          <ErrorText>{start.error}</ErrorText>
          <Button type="submit" disabled={start.busy}>
            Set up
          </Button>
        </form>
      )}
    </Card>
  );
}
