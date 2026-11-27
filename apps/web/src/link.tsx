import type { MouseEvent, ReactNode } from 'react';

/** A link to another screen of the app, without reloading the page. */
export function AppLink(props: {
  to: string;
  navigate: (to: string) => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <a
      href={props.to}
      className={props.className ?? 'tap font-medium underline-offset-2 hover:underline'}
      onClick={(e: MouseEvent) => {
        e.preventDefault();
        props.navigate(props.to);
      }}
    >
      {props.children}
    </a>
  );
}
