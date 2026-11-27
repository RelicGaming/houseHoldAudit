/** On phones, everything that does not have its own tab. */
import { AppLink } from '../link.js';
import { moreLinks } from '../nav.js';
import type { User } from '../screens.js';
import type { Meta } from '../status.js';
import { Button, Card } from '../ui.js';

export function More(props: {
  user: User;
  meta: Meta | null;
  navigate: (to: string) => void;
  onSignOut: () => void;
}) {
  const { user, meta, navigate } = props;
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">More</h1>
      <Card title={user.displayName}>
        <ul className="divide-y divide-slate-200 dark:divide-slate-800">
          {moreLinks(user.role).map((item) => (
            <li key={item.path}>
              <AppLink to={item.path} navigate={navigate} className="block py-3 text-sm">
                {item.label}
              </AppLink>
            </li>
          ))}
        </ul>
        <div className="mt-3">
          <Button kind="quiet" onClick={props.onSignOut}>
            Sign out
          </Button>
        </div>
      </Card>
      {meta && (
        <p className="text-xs text-slate-500">
          v{meta.version} · {meta.currency} · {meta.timezone}
        </p>
      )}
    </div>
  );
}
