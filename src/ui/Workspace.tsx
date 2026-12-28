import { useInvestigationClock } from "./investigationClock";
import { useEffect, useMemo, useState } from "react";
import { RegionalFleet, useRegionalPage } from "./RegionalFleet";
import { ChevronRight, Globe2 } from "lucide-react";
import { mayInspect, mayExport } from "./archiveAccess";
import { useDatabaseDirectory, type observedDatabase } from "./databaseDirectory";
import { api, archiveKey, ExportAccess, isDemoMode, useRead, type Session } from "./api";
import { CommandPalette, type PaletteDemoScenario } from "./CommandPalette";
import { ArchiveScaleSwitcher } from "./SelectMenu";
import { SavedViews } from "./SavedViews";
import { Fleet } from "./Fleet";
import type { FleetSelection } from "./fleetSelection";
import { useFleetPages } from "./fleetPages";
import { Incident } from "./Incident";
import { StateMessage } from "./shared";
import {
  archiveUrl,
  investigationUrl,
  parseRoute,
  rangeKey,
  regionsUrl,
  spaClick,
  useLocationHref,
} from "./navigation";
import { w } from "./i18n";

export function Workspace({
  access,
  savedEnabled,
  regions,
}: {
  savedEnabled: boolean;
  regions: Record<string, string>;
  access: NonNullable<Session["access"]>;
}) {
  useLocationHref();
  const [samples, setSamples] = useState<ReturnType<typeof observedDatabase>[]>([]);
  const [demoScenarios, setDemoScenarios] = useState<PaletteDemoScenario[]>([]);

  useEffect(() => {
    if (!isDemoMode()) return;
    import("./demoMode").then((mod) => {
      setDemoScenarios(mod.getDemoScenarios());
      setSamples(mod.getDemoDatabases());
    });
  }, []);

  const result = useRead(api.connections, "connections");
  const connections = result.status === "ready" ? result.value.connections : [];

  const route = parseRoute();
  const params = route.params;
  const name = route.kind === "archive" || route.kind === "investigate" ? route.archive : null;
  const revision = params.get("revision");
  const fleetArchives = useMemo(
    () => connections.filter((item) => access.archives[item.name]?.view_fleet),
    [connections, access],
  );
  const pages = useFleetPages(
    fleetArchives,
    route.kind !== "investigate",
    result.status === "ready" ? result.value.projected : undefined,
  );
  const regionalPage = useRegionalPage(fleetArchives, regions);
  const [selection, setSelection] = useState<FleetSelection | null>(null);
  const overview = route.kind === "regions" || (route.kind === "home" && fleetArchives.length > 1);

  const candidates = connections.filter((item) =>
    name ? item.name === name : item.revision === revision,
  );
  const connection =
    name || revision ? (candidates.length === 1 ? candidates[0] : undefined) : connections[0];

  const clock = useInvestigationClock(connection, params);
  const nsParam = params.get("namespace") ?? "";
  const dbParam = params.get("database") ?? "";
  const resource = useMemo(
    () => ({
      namespace_id: nsParam,
      database: dbParam,
    }),
    [nsParam, dbParam],
  );

  const directory = useDatabaseDirectory(
    access.archives,
    connection,
    resource,
    samples,
    clock.fleetAnchor,
  );
  const knownMeta = directory.context;

  if (result.status !== "ready")
    return (
      <StateMessage
        view="workspace"
        error={result.status === "error" ? result.message : undefined}
      />
    );

  const investigating = route.kind === "investigate";

  if (overview) {
    return (
      <>
        <CommandPalette
          connections={fleetArchives}
          regions={regions}
          knownResources={directory.resources}
          investigating={false}
          demoScenarios={demoScenarios}
        />
        <RegionalFleet
          connections={fleetArchives}
          regions={regions}
          pages={pages}
          selection={regionalPage}
          canInspect={(archive, selector) => mayInspect(access.archives[archive.name], selector)}
        />
      </>
    );
  }

  if (!connection || !Object.hasOwn(access.archives, connection.name))
    return <StateMessage error={w.badLink} />;
  const grant = access.archives[connection.name];
  const selectedRange = clock.bounds;
  if (selectedRange === "invalid") return <StateMessage error={w.invalidRange} />;
  const around = clock.around;
  if (
    investigating &&
    (revision !== connection.revision ||
      ![resource.namespace_id, resource.database].every((s) => /^[a-f0-9]{64}$/.test(s)) ||
      !Number.isFinite(Date.parse(around)))
  )
    return <StateMessage error={w.badLink} />;
  if (investigating && !mayInspect(grant, resource)) return <StateMessage error={w.role} />;
  const projected = result.value.projected.has(archiveKey(connection));

  return (
    <ExportAccess.Provider value={investigating && mayExport(grant, resource)}>
      <CommandPalette
        connections={fleetArchives}
        regions={regions}
        knownResources={directory.resources}
        investigating={investigating}
        demoScenarios={demoScenarios}
      />
      <nav className="crumb" aria-label={w.workspace}>
        {fleetArchives.length > 1 && (
          <>
            <a
              className="crumb-link region-link"
              href={regionsUrl()}
              onClick={spaClick}
              aria-label={w.regionalFleet}
              title={w.regionalFleet}
            >
              <Globe2 size={13} />
              <span>{w.regionalFleet}</span>
            </a>
            <ChevronRight size={13} className="crumb-sep" />
          </>
        )}
        <ArchiveScaleSwitcher
          current={connection}
          connections={connections}
          regions={regions}
          showRegionsLink={fleetArchives.length > 1}
        />
        <ChevronRight size={13} className="crumb-sep" />
        {investigating ? (
          <a className="crumb-link" href={archiveUrl(connection.name)} onClick={spaClick}>
            {w.fleet}
          </a>
        ) : (
          <span className="crumb-current">{w.fleet}</span>
        )}
        {investigating && knownMeta?.name && (
          <>
            <ChevronRight className="crumb-sep" size={13} aria-hidden />
            <span className="crumb-current crumb-db" title={knownMeta.name} aria-current="location">
              {knownMeta.name}
            </span>
          </>
        )}
        {savedEnabled && (
          <SavedViews
            selected={
              investigating
                ? {
                    connection,
                    resource,
                    around,
                    bounds: selectedRange,
                    view: route.section,
                    incident: params.get("incident"),
                  }
                : null
            }
          />
        )}
      </nav>
      {investigating ? (
        <Incident
          key={JSON.stringify([
            archiveKey(connection),
            resource,
            around,
            clock.preset ?? (selectedRange && rangeKey(selectedRange)),
            // At a fixed cutoff only the case changes. Keep the other panels and their reads.
            selectedRange ? null : params.get("incident"),
          ])}
          connection={connection}
          resource={resource}
          revisionId={params.get("incident")}
          bounds={selectedRange}
          clock={clock}
          onDatabaseName={directory.onDatabaseName}
          projected={projected}
          knownMeta={knownMeta}
        />
      ) : grant.view_fleet ? (
        <Fleet
          key={archiveKey(connection)}
          pages={pages}
          selection={selection}
          onSelection={setSelection}
          connection={connection}
          canInspect={(r) => mayInspect(grant, r)}
          onRowsLoaded={directory.remember}
        />
      ) : (
        <>
          <header className="page-head">
            <div>
              <h1>{w.assigned}</h1>
            </div>
          </header>
          <section className="panel resource-list">
            {grant.resources.map((row) => (
              <div key={row.selector.namespace_id + row.selector.database}>
                {row.inspect_evidence ? (
                  <a
                    href={investigationUrl(connection, row.selector, new Date().toISOString())}
                    onClick={spaClick}
                  >
                    {row.label}
                    <ChevronRight size={15} />
                  </a>
                ) : (
                  <strong>{row.label}</strong>
                )}
              </div>
            ))}
          </section>
        </>
      )}
    </ExportAccess.Provider>
  );
}
