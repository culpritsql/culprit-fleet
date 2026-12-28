import { ChartNoAxesColumn, History } from "lucide-react";
import type { ArchiveScope } from "./api";
import { clockRange } from "./ArchiveRange";
import type { WindowWorkload } from "./archiveTypes";
import { w } from "./i18n";
import { rangeUrl, spaClick, type ArchiveRange } from "./navigation";
import type { Rankings, RankingSection } from "./publishedPages";
import { EmptyResult, ReadNote } from "./ReportState";
import { Population } from "./workload/Population";
import { outcomeLabel } from "./workload/outcomes";

export function Workload({
  workload,
  partial = false,
  range,
  scope,
}: {
  scope: ArchiveScope;
  workload: WindowWorkload;
  partial?: boolean;
  range: ArchiveRange;
}) {
  const sections =
    workload.kind === "evaluated"
      ? workload.analysis.sections.filter((section) => section.analysis.workload?.queries.length)
      : [];
  if (!sections.length) {
    return (
      <EmptyResult
        icon={ChartNoAxesColumn}
        title={partial ? w.incompleteRead : w.emptySql}
        range={range}
      />
    );
  }
  return sections.map((section) => (
    <Population
      key={section.analysis_id}
      scope={scope}
      range={range}
      section={{
        observed: section.observed,
        queries: section.analysis.workload!.queries,
        timeline: section.analysis.workload!.timeline,
        plans: section.plan_references,
        totals: section.analysis.runtime_totals,
        changes: section.comparison.changes,
        label:
          sections.length > 1 && section.population.kind === "population"
            ? section.population.identity.id
            : undefined,
      }}
    />
  ));
}

function cohortLabel({ cohort, run_end }: RankingSection) {
  const name =
    Object.entries(cohort.qualifiers)
      .map(([key, value]) => `${key.replaceAll("_", " ")} ${value}`)
      .join(" · ") || cohort.id;
  return run_end ? outcomeLabel(run_end) + " · " + name : name;
}

export function RankedWorkload({
  rankings,
  scope,
  range,
}: {
  rankings: Rankings;
  scope: ArchiveScope;
  range: ArchiveRange;
}) {
  const sections = rankings.sections.filter((section) => section.queries.length);
  const incomplete = rankings.partial || rankings.unranked > 0;
  const boundary = rankings.earlier_until;
  const earlier =
    boundary &&
    Date.parse(boundary) > Date.parse(range.from) &&
    Date.parse(boundary) < Date.parse(range.until)
      ? { ...range, until: boundary }
      : null;
  const latest = rankings.latest_interval;
  if (!sections.length && !incomplete && !rankings.intervals && latest) {
    return (
      <EmptyResult
        icon={ChartNoAxesColumn}
        title={w.noClosedIntervals}
        hint={clockRange(latest)}
        action={
          <a
            className="button"
            onClick={spaClick}
            href={rangeUrl({ ...latest, recorded_before: range.recorded_before })}
          >
            <History size={15} aria-hidden />
            {w.latestInterval}
          </a>
        }
      />
    );
  }
  if (rankings.oversized) {
    return <EmptyResult icon={ChartNoAxesColumn} range={range} title={w.oversizedInterval} />;
  }
  return (
    <>
      {earlier && (
        <div className="workload-periods">
          <span>{w.workloadRecent}</span>
          <a className="button" onClick={spaClick} href={rangeUrl(earlier)}>
            <History size={15} aria-hidden />
            {w.earlierIntervals}
          </a>
        </div>
      )}
      {!sections.length ? (
        <EmptyResult
          icon={ChartNoAxesColumn}
          range={earlier ? undefined : range}
          title={incomplete ? w.incompleteRead : w.emptySql}
        />
      ) : (
        incomplete && <ReadNote>{w.someRanked}</ReadNote>
      )}
      {sections.map((section) => (
        <Population
          key={JSON.stringify([section.source, section.population, section.cohort, section.from])}
          section={{
            observed: section,
            labels: section.labels,
            origins: section.origins,
            changes: section.comparison,
            queries: section.queries,
            plans: section.plan_references,
            label: sections.length > 1 ? cohortLabel(section) : undefined,
          }}
          range={range}
          scope={scope}
        />
      ))}
    </>
  );
}
