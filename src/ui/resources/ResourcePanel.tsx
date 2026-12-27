import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { Metric } from "../../../vendor/culprit/app/src/gen/Metric";
import type { StorageField } from "../../../vendor/culprit/app/src/gen/StorageField";

export function ResourceHeader({
  icon: Icon,
  title,
  summary,
  children,
}: {
  icon: LucideIcon;
  title: string;
  summary: string | undefined;
  children?: ReactNode;
}) {
  return (
    <header className="panel-head">
      <div className="panel-head-copy">
        <h2 className="icon-heading">
          <Icon size={18} />
          {title}
        </h2>
        <small>{summary}</small>
      </div>
      {children}
    </header>
  );
}

export function MetricChips({ items }: { items: Metric[] | StorageField[] }) {
  if (!items.length) return null;
  return (
    <div className="diag-metrics-row">
      {items.map((item, index) => (
        <span key={"text" in item ? index : item.key} className="diag-metric-chip">
          <small>{item.label}</small>
          <b>{"text" in item ? (item.text ?? String(item.value)) : (item.value ?? "—")}</b>
        </span>
      ))}
    </div>
  );
}
