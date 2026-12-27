import { useEffect, useRef, type ReactNode } from "react";
import { FolderGit2, Info, Search, X } from "lucide-react";
import type { Engine } from "../../vendor/culprit/app/src/gen/Engine";
import type { WarehouseFleetRow } from "../../vendor/culprit/app/src/gen/WarehouseFleetRow";
import { EngineBadge } from "./EngineBadge";
import { SelectMenu } from "./SelectMenu";
import { fleetOptions, type FleetChange, type FleetSelection, type SortMode } from "./fleetSelection";
import { w } from "./i18n";

interface SelectionProps {
  selected: FleetSelection;
  change: FleetChange;
}

function SearchBox({ search, onChange }: { search: string; onChange: (value: string) => void }) {
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onSlash = (e: KeyboardEvent) => {
      if (
        e.key === "/" &&
        !e.metaKey &&
        !e.ctrlKey &&
        document.activeElement?.tagName !== "INPUT" &&
        document.activeElement?.tagName !== "TEXTAREA"
      ) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onSlash);
    return () => window.removeEventListener("keydown", onSlash);
  }, []);
  return (
    <div className="search-box">
      <Search size={14} />
      <input
        ref={searchRef}
        value={search}
        placeholder={w.searchFleet}
        aria-label={w.searchFleet}
        onChange={(e) => onChange(e.target.value)}
      />
      {search ? (
        <button
          type="button"
          className="clear-search"
          aria-label={w.resetSearch}
          onClick={() => onChange("")}
        >
          <X size={13} />
        </button>
      ) : (
        <kbd aria-hidden="true">/</kbd>
      )}
    </div>
  );
}

function SortResources({
  sort,
  allowUtilization,
  change,
}: {
  sort: SortMode;
  allowUtilization: boolean;
  change: FleetChange;
}) {
  return (
    <SelectMenu<SortMode>
      label={w.fleetSort}
      value={sort}
      onChange={(next) => {
        change({ sort: next });
      }}
      options={[
        {
          value: "attention",
          label: w.sortAttention,
          detail: w.sortAttentionDetail,
        },
        ...(allowUtilization || sort === "utilization"
          ? [
              {
                value: "utilization" as const,
                label: w.sortUtilization,
                detail: w.sortUtilizationDetail,
              },
            ]
          : []),
        {
          value: "incidents",
          label: w.sortIncidents,
          detail: w.sortIncidentsDetail,
        },
        {
          value: "resource",
          label: w.sortResource,
          detail: w.sortResourceDetail,
        },
      ]}
    />
  );
}

function FilterChoices<T extends string>({
  label,
  all,
  values,
  active,
  select,
  render,
}: {
  label: string;
  all: string;
  values: T[];
  active: T | null;
  select: (value: T | null) => void;
  render: (value: T) => ReactNode;
}) {
  if (values.length < 2 && !active) return null;
  return (
    <div className="filter-chips" role="group" aria-label={label}>
      {[null, ...values].map((value) => (
        <button
          type="button"
          className="chip"
          key={JSON.stringify(value)}
          data-active={active === value}
          aria-pressed={active === value}
          onClick={() => select(active === value ? null : value)}
        >
          {value === null ? all : render(value)}
        </button>
      ))}
    </div>
  );
}

function Filters({
  options,
  selected,
  change,
}: SelectionProps & { options: ReturnType<typeof fleetOptions> }) {
  const { engines, environments, pools } = options;
  const { engineFilter, envFilter, groupByPool } = selected;
  if (
    environments.length < 2 &&
    engines.length < 2 &&
    !envFilter &&
    !engineFilter &&
    !pools &&
    !groupByPool
  )
    return null;
  return (
    <div className="filter-bar">
      <FilterChoices
        label={w.fleetEnvironment}
        all={w.fleetAllEnvs}
        values={environments}
        active={envFilter}
        select={(envFilter) => change({ envFilter })}
        render={(value) => value}
      />
      <FilterChoices
        label={w.engine}
        all={w.fleetAllEngines}
        values={engines}
        active={engineFilter}
        select={(engineFilter) => change({ engineFilter })}
        render={(engine) => (
          <>
            <EngineBadge engine={engine} compact />
            <span>{engine.toUpperCase()}</span>
          </>
        )}
      />
      <div className="filter-bar-end">
        {(pools || groupByPool) && (
          <button
            type="button"
            className="chip"
            data-active={groupByPool}
            aria-pressed={groupByPool}
            onClick={() => change({ groupByPool: !groupByPool })}
          >
            <FolderGit2 size={13} />
            {w.groupByPool}
          </button>
        )}
      </div>
    </div>
  );
}

function ResourceToolbar({
  rows,
  commonEngine,
  commonGaps,
}: {
  rows: WarehouseFleetRow[];
  commonEngine: Engine | null;
  commonGaps: boolean;
}) {
  const incidents = rows.reduce((sum, row) => sum + row.active_incidents, 0);
  return (
    <div className="fleet-visible">
      <h2>
        {w.table} <span aria-label={w.shown}>{rows.length}</span>
      </h2>
      {commonEngine && <EngineBadge engine={commonEngine} />}
      {incidents > 0 && (
        <span className="count-pill pill-danger">
          {w.incidents} {incidents}
        </span>
      )}
      {commonGaps && (
        <span className="fleet-analysis-gap">
          <Info size={13} />
          {w.analysisGaps}
        </span>
      )}
    </div>
  );
}

export function FleetControls({
  rows,
  visible,
  engine,
  commonGaps,
  selected,
  change,
}: SelectionProps & {
  rows?: WarehouseFleetRow[];
  visible: WarehouseFleetRow[];
  engine: Engine | null;
  commonGaps: boolean;
}) {
  const { search, sort, attention } = selected;
  const options = fleetOptions(rows ?? []);
  return (
    <>
      <div className="panel-head fleet-panel-head">
        {rows ? (
          <ResourceToolbar rows={visible} commonEngine={engine} commonGaps={commonGaps} />
        ) : (
          <h2>{w.table}</h2>
        )}
        <div className="fleet-controls">
          <SearchBox search={search} onChange={(search) => change({ search })} />
          <div className="switcher">
            {[false, true].map((value) => (
              <button
                type="button"
                key={String(value)}
                aria-pressed={attention === value}
                onClick={() => {
                  change({ attention: value });
                }}
              >
                {value ? w.attentionOnly : w.all}
              </button>
            ))}
          </div>
          {rows && (rows.length > 1 || sort !== "attention") && (
            <SortResources sort={sort} allowUtilization={options.utilization} change={change} />
          )}
        </div>
      </div>
      {rows && <Filters options={options} selected={selected} change={change} />}
    </>
  );
}
