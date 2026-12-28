import { useState } from "react";
import type { InvestigationClock } from "./investigationClock";
import type { ArchiveScope } from "./api";
import { useInvestigation } from "./investigationReads";
import { useDatabaseReads, type SchemaView } from "./databaseReads";
import { activeSection, useLocationHref, type ArchiveRange } from "./navigation";
import { ErrorBoundary } from "./ErrorBoundary";
import { InvestigationHeader } from "./InvestigationHeader";
import type { DatabaseContext } from "./databaseDirectory";
import { InvestigationTimeline } from "./InvestigationTimeline";
import { PublishedWindow } from "./PublishedWindow";
import { Triage } from "./Triage";
import { WindowData } from "./WindowData";
import { ReadProgress, StateMessage } from "./shared";

interface InvestigationProps extends ArchiveScope {
  revisionId: string | null;
  bounds: ArchiveRange | null;
  clock: InvestigationClock;
  onDatabaseName: (name: string) => void;
  projected: boolean;
  knownMeta?: DatabaseContext | null;
}

export function Incident({
  connection,
  resource,
  revisionId,
  bounds,
  clock,
  onDatabaseName,
  projected,
  knownMeta,
}: InvestigationProps) {
  useLocationHref();
  const section = activeSection();
  const investigation = useInvestigation(
    { connection, resource },
    clock,
    onDatabaseName,
    !projected && !bounds,
  );
  const [schemaView, setSchemaView] = useState<SchemaView>("schema");
  const reads = useDatabaseReads({
    investigation,
    section,
    schemaView,
    bounds,
    clock,
    revisionId,
    projected,
  });
  const { scope, range, lookup, detail } = reads;
  function content() {
    if (!range)
      return (
        <StateMessage
          view={section}
          error={lookup.status === "error" ? lookup.message : undefined}
          retry={lookup.retry}
        />
      );
    switch (section) {
      case "incident":
        return (
          <Triage
            scope={scope}
            range={range}
            reads={reads}
            revisionId={revisionId}
            knownMeta={knownMeta}
          />
        );
      case "timeline":
        return <InvestigationTimeline scope={scope} range={range} reads={reads} />;
      case "schema":
        return (
          <PublishedWindow
            {...scope}
            report={range}
            firstPage={detail}
            schema={{ view: schemaView, select: setSchemaView }}
          />
        );
      case "workload":
      case "resources":
        return (
          <WindowData
            {...scope}
            report={range}
            view={section}
            result={detail}
            totals={reads.totals}
            gauges={reads.gauges}
          />
        );
    }
  }

  return (
    <>
      <InvestigationHeader
        connection={connection}
        knownMeta={knownMeta}
        section={section}
        view={reads.view}
        clock={clock}
        range={range}
      />
      {reads.refreshing && <ReadProgress />}
      <ErrorBoundary resetKey={section}>
        {content()}
        {reads.history?.status === "error" && (
          <StateMessage error={reads.history.message} retry={reads.history.retry} />
        )}
      </ErrorBoundary>
    </>
  );
}
