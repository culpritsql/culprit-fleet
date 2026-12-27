import { LazyPlanViewer } from "./viewers";
import type { QueryStat } from "./archiveTypes";
import { Suspense, useState } from "react";
import type { Plan } from "../../vendor/culprit/app/src/gen/Plan";
import { useTheme } from "./themes";
import { useLocale, w } from "./i18n";

export function CapturedPlan({ plan, query, label }: { plan: Plan; query?: QueryStat; label?: string }) {
  useLocale();
  const [open, setOpen] = useState(false);
  const { colorMode } = useTheme();
  return (
    <details className="captured-plan-details" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{label ?? w.executionPlan}</summary>
      {open && (
        <Suspense fallback={<p role="status">{w.loading}</p>}>
          <LazyPlanViewer plan={plan} query={query} theme={colorMode} />
        </Suspense>
      )}
    </details>
  );
}
