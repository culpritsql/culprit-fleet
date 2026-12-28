import { useLayoutEffect, useRef } from "react";
import { AlertTriangle, ArrowUpRight, FolderGit2, RefreshCw } from "lucide-react";
import type { DatabaseContext } from "./databaseDirectory";
import type { IncidentView } from "./incidentIndex";
import { incidentEpisodes, incidentTone } from "./incidentEpisodes";
import type { WarehouseConnectionRef } from "./api";
import type { InvestigationClock } from "./investigationClock";
import { RangeSelection } from "./ArchiveRange";
import { EngineBadge } from "./EngineBadge";
import {
  investigationUrl,
  sectionUrl,
  spaClick,
  type ArchiveRange,
  type Section,
} from "./navigation";
import { quantity, stamp } from "./shared";
import { useLocale, w } from "./i18n";

const HIGH_NEIGHBOR_CPU_PERCENT = 85;

interface HeaderProps {
  connection: WarehouseConnectionRef;
  section: Section;
  range?: ArchiveRange;
  clock: InvestigationClock;
  view: IncidentView | null;
  knownMeta?: DatabaseContext | null;
}

function tabLabels(): Record<Section, string> {
  return {
    incident: w.progress,
    workload: w.workload,
    resources: w.resourcesTab,
    schema: w.schema,
    timeline: w.timeline,
  };
}

function InvestigationTabs({ section, view }: Pick<HeaderProps, "section" | "view">) {
  const episodes = incidentEpisodes(view?.report);
  const incidentCount = episodes.length;
  const hasActiveIncident = view && episodes.some(({ head }) => incidentTone(head.entry, view.report.from) === "danger");
  const locale = useLocale();
  const tabsRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    // Keep a deep-linked tab in view without scrolling the document.
    const bar = tabsRef.current;
    const active = bar?.querySelector('[aria-current="page"]');
    if (!bar || !active) return;
    const clip = bar.getBoundingClientRect();
    const item = active.getBoundingClientRect();
    if (item.left < clip.left) bar.scrollLeft += item.left - clip.left;
    else if (item.right > clip.right) bar.scrollLeft += item.right - clip.right;
  }, [section, locale, incidentCount]);

  const tabs = tabLabels();
  return (
    <nav ref={tabsRef} className="tabs" aria-label={w.resourceViews}>
      {(Object.entries(tabs) as [Section, string][]).map(([key, label]) => {
        const count = key === "incident" ? incidentCount : 0;
        return (
          <a
            key={key}
            aria-current={key === section ? "page" : undefined}
            href={sectionUrl(key)}
            onClick={spaClick}
          >
            <span>{label}</span>
            {count > 0 && (
              <span
                className={`tab-badge ${hasActiveIncident ? "tab-badge-danger" : ""}`}
                aria-hidden="true"
              >
                {count}
              </span>
            )}
          </a>
        );
      })}
    </nav>
  );
}

export function InvestigationHeader({
  connection,
  section,
  range,
  clock,
  view,
  knownMeta,
}: HeaderProps) {
  useLocale();
  const firstDisplay = view?.report.incidents[0]?.display;
  const dbTitle =
    knownMeta?.name ?? firstDisplay?.database_name ?? firstDisplay?.connection_alias ?? w.database;
  const loadingTitle = !knownMeta?.name && !range;
  const freshness = knownMeta?.freshness;
  const envBadge = knownMeta?.environment ?? firstDisplay?.environment ?? null;
  const sharedGroup = knownMeta?.sharedGroup ?? null;
  const poolSiblings = knownMeta?.poolSiblings ?? [];
  const noisySibling = poolSiblings.find(
    (s) =>
      s.freshness !== "stale" &&
      (s.activeIncidents > 0 || (s.cpuPct ?? 0) >= HIGH_NEIGHBOR_CPU_PERCENT),
  );

  return (
    <>
      <header className="page-head db-page-head">
        <div>
          <div className="db-head-title-row">
            <h1 className={loadingTitle ? "loading-title" : undefined}>
              {loadingTitle ? w.database : dbTitle}
            </h1>
            {knownMeta?.engine && <EngineBadge engine={knownMeta.engine} />}
            {envBadge && (
              <span className="env-pill">
                <i className={`env-dot env-${envBadge.toLowerCase()}`} />
                {envBadge}
              </span>
            )}
            {sharedGroup && (
              <span className="pool-context-pill" title={w.visibleMembers}>
                <FolderGit2 size={12} />
                <span>
                  {sharedGroup.label} ·{" "}
                  {w.databaseCount.replace("{n}", quantity(poolSiblings.length + 1))}
                </span>
              </span>
            )}
            {noisySibling && (
              <a
                className="noisy-neighbor-pill"
                title={w.observed + " · " + stamp(noisySibling.latestCollectedUntil)}
                href={investigationUrl(
                  connection,
                  noisySibling.selector,
                  noisySibling.around,
                  "incident",
                )}
                onClick={spaClick}
              >
                <AlertTriangle size={12} />
                <span>
                  {w.siblingLabel.replace("{name}", () => noisySibling.name)}:{" "}
                  {noisySibling.activeIncidents > 0
                    ? w.inProgressCount.replace("{n}", quantity(noisySibling.activeIncidents))
                    : `CPU ${noisySibling.cpuPct}%`}
                </span>
                <ArrowUpRight size={12} />
              </a>
            )}
          </div>
          {knownMeta?.latestCollectedUntil && (
            <p className="archive-clock">
              <span>
                {w.observed}{" "}
                <time dateTime={knownMeta.latestCollectedUntil}>
                  {stamp(knownMeta.latestCollectedUntil)}
                </time>
              </span>
              {freshness === "stale" && <span className="status stale">{w.noNewData}</span>}
            </p>
          )}
        </div>
        {range ? (
          <div className="window-tools">
            <div className="range-actions">
              <RangeSelection range={range} clock={clock} />
              <button
                className="range-refresh"
                type="button"
                aria-label={w.refresh}
                title={w.refresh}
                onClick={clock.refresh}
              >
                <RefreshCw size={15} />
              </button>
            </div>
            <small>
              {w.asof} <time dateTime={range.recorded_before}>{stamp(range.recorded_before)}</time>
            </small>
          </div>
        ) : !range ? (
          <div className="window-tools loading-range" aria-hidden="true">
            <i />
            <i />
          </div>
        ) : null}
      </header>

      <InvestigationTabs section={section} view={view} />
    </>
  );
}
