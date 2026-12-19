import type { ReactNode } from "react";
import { Inbox, Loader2, PlugZap, Search, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";

export function PageHeader({ title, description, actions, badge }: { title: string; description?: string; actions?: ReactNode; badge?: ReactNode }) {
  return (
    <header className="mb-5 flex flex-wrap items-end justify-between gap-4">
      <div>
        <div className="flex items-center gap-2">
          <h1 className="text-[22px] font-semibold tracking-tight text-foreground">{title}</h1>
          {badge}
        </div>
        {description && <p className="mt-1 max-w-2xl text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Panel({ title, actions, children, className, bodyClassName, tourId }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; bodyClassName?: string; tourId?: string }) {
  return (
    <section className={cn("panel overflow-hidden", className)} data-tour={tourId}>
      {(title || actions) && (
        <div className="flex items-center justify-between gap-3 border-b px-4 py-2.5">
          <h2 className="text-[13px] font-semibold text-silver">{title}</h2>
          {actions && <div className="flex items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={cn("p-4", bodyClassName)}>{children}</div>
    </section>
  );
}

export function SummaryCard({ label, value, icon: Icon, hint }: { label: string; value: ReactNode; icon: LucideIcon; hint?: string }) {
  return (
    <div className="panel flex items-start justify-between p-4">
      <div>
        <div className="text-[12px] text-muted-foreground">{label}</div>
        <div className="tnum mt-1 text-[26px] font-semibold tracking-tight">{value}</div>
        {hint && <div className="mt-0.5 text-[11px] text-subtle">{hint}</div>}
      </div>
      <div className="rounded-lg border bg-surface-2 p-2 text-silver"><Icon className="size-4" aria-hidden /></div>
    </div>
  );
}

export function EmptyState({ title, description, icon: Icon = Inbox, action }: { title: string; description?: string; icon?: LucideIcon; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
      <div className="rounded-xl border bg-surface-2 p-3 text-muted-foreground"><Icon className="size-5" aria-hidden /></div>
      <div className="font-medium">{title}</div>
      {description && <p className="max-w-sm text-muted-foreground">{description}</p>}
      {action}
    </div>
  );
}

export function LoadingState({ label = "Loading…" }: { label?: string }) {
  return (
    <div role="status" className="flex items-center justify-center gap-2 py-12 text-muted-foreground">
      <Loader2 className="size-4 animate-spin" aria-hidden /> {label}
    </div>
  );
}

export function PendingNotice({ title = "Integration pending", children }: { title?: string; children: ReactNode }) {
  return (
    <div role="note" className="flex gap-3 rounded-lg border border-info/25 bg-info/5 px-3.5 py-2.5 text-[12.5px]">
      <PlugZap className="mt-0.5 size-4 shrink-0 text-info" aria-hidden />
      <div><span className="font-medium text-info">{title}. </span><span className="text-muted-foreground">{children}</span></div>
    </div>
  );
}

export function SearchInput({ value, onChange, placeholder = "Search…", className }: { value: string; onChange: (v: string) => void; placeholder?: string; className?: string }) {
  return (
    <div className={cn("relative", className)}>
      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-subtle" aria-hidden />
      <Input aria-label={placeholder} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="h-8 w-56 bg-surface-2 pl-8 text-[12.5px]" />
    </div>
  );
}

export function Missing({ text = "Not in source data" }: { text?: string }) {
  return <span className="text-subtle italic">{text}</span>;
}

export function KV({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b py-2 last:border-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tnum text-right">{children}</dd>
    </div>
  );
}
