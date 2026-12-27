import { useCallback, useMemo, useState } from "react";
import type { WarehouseFleetRow } from "../../vendor/culprit/app/src/gen/WarehouseFleetRow";
import {
  archiveKey,
  type ArchiveAccess,
  type PublishedResourceSelector,
  type WarehouseConnectionRef,
} from "./api";
import { mayInspect, sameDatabase } from "./archiveAccess";

// A destination can be linked without knowing anything about its health.
export interface DatabaseDestination {
  name: string;
  archive: WarehouseConnectionRef;
  selector: PublishedResourceSelector;
  around: string;
  engine: WarehouseFleetRow["engine"];
  environment: WarehouseFleetRow["environment"];
}

interface ObservedDatabase extends DatabaseDestination {
  freshness: WarehouseFleetRow["freshness"];
  latestCollectedUntil: string;
  sharedGroup: WarehouseFleetRow["shared_group"];
  activeIncidents: number;
  cpuPct: number | null;
}

export interface DatabaseContext {
  name: string;
  engine: DatabaseDestination["engine"] | null;
  environment?: DatabaseDestination["environment"];
  latestCollectedUntil?: string;
  freshness?: ObservedDatabase["freshness"];
  sharedGroup?: ObservedDatabase["sharedGroup"];
  poolSiblings?: ObservedDatabase[];
}

export function observedDatabase(
  archive: WarehouseConnectionRef,
  row: WarehouseFleetRow,
): ObservedDatabase {
  return {
    archive,
    selector: row.selector,
    name: row.database_name,
    engine: row.engine,
    environment: row.environment,
    around: row.latest_observed_until ?? row.latest_collected_until,
    latestCollectedUntil: row.latest_collected_until,
    freshness: row.freshness,
    sharedGroup: row.shared_group,
    activeIncidents: row.active_incidents,
    cpuPct: row.telemetry?.cpu_pct ?? null,
  };
}

function contextFor(
  resources: ObservedDatabase[],
  archive: WarehouseConnectionRef,
  selected: PublishedResourceSelector,
  fleetAnchor: string | null,
): DatabaseContext | undefined {
  const local = resources.filter((item) => archiveKey(item.archive) === archiveKey(archive));
  const hit = local.find((item) => sameDatabase(item.selector, selected));
  if (!hit) return;
  const { name, engine, environment } = hit;
  // A relative or historical selection has its own clock. A Fleet row can
  // supply the name but cannot describe sibling pressure in that window.
  if (hit.around !== fleetAnchor) return { name, engine, environment };
  const pool = hit.sharedGroup;
  const poolSiblings = pool
    ? local.filter(
        (item) =>
          item !== hit &&
          item.sharedGroup?.member_kind === pool.member_kind &&
          item.sharedGroup.member_id === pool.member_id,
      )
    : [];
  return {
    name,
    engine,
    environment,
    poolSiblings,
    sharedGroup: pool,
    latestCollectedUntil: hit.latestCollectedUntil,
    freshness: hit.freshness,
  };
}

/** One visible page per archive, owned by the authenticated workspace.
 * Deep links may learn a label independently of Fleet discovery. A label
 * never becomes a grant or leaks to another namespace or archive revision. */
export function useDatabaseDirectory(
  archives: Record<string, ArchiveAccess>,
  connection: WarehouseConnectionRef | undefined,
  resource: PublishedResourceSelector,
  samples: ObservedDatabase[],
  fleetAnchor: string | null,
) {
  const [pages, setPages] = useState<Map<string, ObservedDatabase[]>>(new Map());
  const remember = useCallback(
    (rows: WarehouseFleetRow[]) => {
      if (!connection) return;
      const grant = archives[connection.name];
      if (!grant) return;
      const visible = rows
        .filter((row) => mayInspect(grant, row.selector))
        .map((row) => observedDatabase(connection, row));
      setPages((previous) => new Map(previous).set(connection.name, visible));
    },
    [connection, archives],
  );
  const resources = useMemo(
    () => [
      ...samples.filter(
        (item) =>
          !pages.has(item.archive.name) &&
          archives[item.archive.name] &&
          mayInspect(archives[item.archive.name], item.selector),
      ),
      ...Array.from(pages.values()).flat(),
    ],
    [samples, pages, archives],
  );

  const key = JSON.stringify([
    connection && archiveKey(connection),
    resource.namespace_id,
    resource.database,
  ]);
  const [label, setLabel] = useState<{ key: string; name: string }>();
  const onDatabaseName = useCallback(
    (name: string) => {
      setLabel((prior) => (prior?.key === key && prior.name === name ? prior : { key, name }));
    },
    [key],
  );
  const context = useMemo(() => {
    if (!connection) return;
    const observed = contextFor(resources, connection, resource, fleetAnchor);
    if (observed) return observed;
    const assigned = archives[connection.name]?.resources.find((row) =>
      sameDatabase(row.selector, resource),
    );
    const name = assigned?.label ?? (label?.key === key ? label.name : null);
    return name ? { name, engine: null } : undefined;
  }, [resources, connection, archives, resource, key, label, fleetAnchor]);
  return { resources, remember, context, onDatabaseName };
}
