import { lazy, Suspense } from "react";

async function planViewer() {
  const [mod] = await Promise.all([
    import("@culpritsql/plan-viewer"),
    import("@culpritsql/plan-viewer/styles.css"),
  ]);
  return mod;
}

export const LazySql = lazy(async () => ({ default: (await planViewer()).Sql }));
export const LazyPlanViewer = lazy(async () => ({ default: (await planViewer()).PlanViewer }));
export const LazyPlanDiffViewer = lazy(async () => ({ default: (await planViewer()).PlanDiffViewer }));
export const LazyDeadlockViewer = lazy(async () => ({ default: (await planViewer()).DeadlockViewer }));

export function CapturedSql({ text }: { text: string }) {
  return (
    <Suspense fallback={<code>{text}</code>}>
      <LazySql text={text} />
    </Suspense>
  );
}
