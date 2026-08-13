import type { ButtonHTMLAttributes, PropsWithChildren } from 'react';

export function Button({ className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button className={`ono-button ${className}`.trim()} {...props} />;
}

export function Panel({ children, className = '' }: PropsWithChildren<{ className?: string }>) {
  return <section className={`ono-panel ${className}`.trim()}>{children}</section>;
}

export function StatusDot({ state }: { state: 'verified' | 'scanning' | 'warning' }) {
  return <span className={`status-dot status-dot--${state}`} aria-hidden="true" />;
}
