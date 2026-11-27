/** Where you are told about each kind of thing. Saved as soon as a box is ticked. */
import { EVENT_LABELS, withChoice, type Pref } from '../channels-logic.js';
import { Card, ErrorText } from '../ui.js';
import { useAction, useLoad, type Api } from '../use-load.js';

const PLACES = [
  ['inApp', 'In the app'],
  ['ntfy', 'ntfy'],
  ['homeAssistant', 'Home Assistant'],
] as const;

export function NotificationPrefs({ api }: { api: Api }) {
  const url = '/api/v1/notifications/prefs';
  const { data, error, reload } = useLoad<{ prefs: Pref[] }>(api, url);
  const action = useAction(reload);
  return (
    <Card title="Notifications">
      <ErrorText>{error ?? action.error}</ErrorText>
      {data?.prefs.map((pref) => (
        <fieldset key={pref.event} className="py-2 text-sm">
          <legend className="font-medium">{EVENT_LABELS[pref.event]}</legend>
          <div className="flex flex-wrap gap-x-4">
            {PLACES.map(([key, label]) => (
              <label key={key} className="flex min-h-11 items-center gap-2 sm:min-h-8">
                <input
                  type="checkbox"
                  checked={pref[key]}
                  onChange={(e) =>
                    action.act(() =>
                      api('PUT', url, {
                        prefs: withChoice(data.prefs, pref.event, key, e.target.checked),
                      }),
                    )
                  }
                />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
      ))}
      <p className="mt-2 text-xs text-slate-500">
        ntfy and Home Assistant only work once an admin has added a channel.
      </p>
    </Card>
  );
}
