import * as React from 'react';
import { cn } from '../../utils/cn';

export function Card({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'rounded-xl border border-[#E2E8EE] bg-white text-slate-900',
        className,
      )}
      {...props}
    />
  );
}
