import type { ComponentProps, ReactNode } from "react";

import { cn } from "../../lib/utils";

export function ThreadDetailsSection({
  headingId,
  title,
  icon,
  actions,
  separated: _separated = true,
  showHeading = true,
  children,
  ...props
}: Omit<ComponentProps<"section">, "className" | "style" | "title" | "aria-labelledby"> & {
  headingId: string;
  title: string;
  icon?: ReactNode;
  actions?: ReactNode;
  separated?: boolean;
  showHeading?: boolean;
}) {
  return (
    <section
      {...props}
      aria-labelledby={showHeading ? headingId : undefined}
      aria-label={showHeading ? undefined : title}
      // A row can still render nothing (a fresh draft quiets Git actions), so an empty section collapses cleanly.
      className="rounded-xl border border-border/70 bg-card px-2 pt-2 pb-2.5 shadow-2xs has-[>div:last-child:empty]:hidden"
    >
      <div
        className={cn(
          "mb-1.5 flex min-h-7 min-w-0 items-center justify-between gap-2 border-b border-border/50 px-2 pb-1.5",
          !showHeading && "hidden",
        )}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {icon ? (
            <span
              aria-hidden="true"
              className="inline-flex size-4.5 shrink-0 items-center justify-center rounded-md bg-muted/85 text-foreground/65"
            >
              {icon}
            </span>
          ) : null}
          <h3
            id={headingId}
            className="min-w-0 truncate text-xs font-semibold text-foreground/90 select-none"
          >
            {title}
          </h3>
        </span>
        {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}
