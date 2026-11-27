/** The screens under "Money". */
const TABS = [
  { path: '/money', label: 'Expenses' },
  { path: '/mortgage', label: 'Mortgage & offset' },
  { path: '/contributions', label: 'Contributions' },
];

export function MoneyTabs({ path, navigate }: { path: string; navigate: (to: string) => void }) {
  return (
    <nav className="flex gap-1 overflow-x-auto" aria-label="Money">
      {TABS.map((tab) => (
        <a
          key={tab.path}
          href={tab.path}
          aria-current={path === tab.path ? 'page' : undefined}
          onClick={(e) => {
            e.preventDefault();
            navigate(tab.path);
          }}
          className={`rounded-md px-3 py-1.5 text-sm whitespace-nowrap ${path === tab.path ? 'bg-brand-50 font-medium text-brand-800 dark:bg-slate-800 dark:text-white' : ''}`}
        >
          {tab.label}
        </a>
      ))}
    </nav>
  );
}
