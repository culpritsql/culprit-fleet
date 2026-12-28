import type { SchemaView } from "./databaseReads";
import { verifiedPage } from "./publishedPages";
import { useFindingStatements } from "./FindingStatements";
import { Advisors } from "./Advisors";
import { VerifiedDetails } from "./PublishedSignals";
import { EmptyResult, ReadDetails, WindowNotes } from "./ReportState";
import type { IncidentReadReport } from "./archiveTypes";
import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Layers3, SlidersHorizontal, TableProperties } from "lucide-react";
import type { PublishedResourceCursor } from "../../vendor/culprit/app/src/gen/PublishedResourceCursor";
import { useWindowPage, type InvestigationScope } from "./investigationReads";
import { PublishedAnalysis } from "./PublishedAnalysis";
import { nativePublishedPage, type PublishedArea } from "./nativePublished";
import { SchemaExplorer } from "./SchemaExplorer";
import { ReadProgress, StateMessage, quantity, stamp } from "./shared";
import { w } from "./i18n";

type WindowProps = InvestigationScope & {
  report: Pick<IncidentReadReport, "from" | "until" | "recorded_before">;
  area?: PublishedArea;
  firstPage?: ReturnType<typeof useWindowPage>;
};

export function PublishedWindow({
  schema,
  ...props
}: WindowProps & { schema?: { view: SchemaView; select: (next: SchemaView) => void } }) {
  if (!schema) return <WindowContents {...props} purpose="answers" />;
  const purpose = schema.view;
  const catalog = purpose === "schema";
  return (
    <div className="published-stack">
      <div className="switcher schema-sections" role="group" aria-label={w.schema}>
        <button type="button" aria-pressed={catalog} onClick={() => schema.select("schema")}>
          <TableProperties size={15} aria-hidden />
          {w.schemaCatalog}
        </button>
        <button type="button" aria-pressed={!catalog} onClick={() => schema.select("answers")}>
          <Layers3 size={15} aria-hidden />
          {w.schemaAdvice}
        </button>
      </div>
      <WindowContents key={purpose} {...props} purpose={purpose} />
    </div>
  );
}

function WindowContents({
  connection,
  resource,
  windows,
  report,
  area: initialArea = "changes",
  firstPage,
  purpose,
}: WindowProps & {
  purpose: "schema" | "answers" | "verified-answers";
}) {
  const showCatalog = purpose === "schema";
  const inspecting = purpose === "verified-answers";
  const [filterArea, setFilterArea] = useState<PublishedArea>(initialArea);
  // Keep the user's view and filters across a refresh. Only the cursor
  // belongs to the exact publication cutoff that issued it.
  const key = JSON.stringify([report.from, report.until, report.recorded_before]);
  const [pagination, setPagination] = useState<{
    key: string;
    cursors: (PublishedResourceCursor | null)[];
  }>({ key, cursors: [null] });
  const cursors = key === pagination.key ? pagination.cursors : [null];
  const after = cursors[cursors.length - 1];
  const shared = !after ? firstPage : undefined;
  const fetched = useWindowPage(
    shared ? undefined : windows,
    report,
    after ? "verified-answers" : purpose,
    after,
  );
  const result = shared ?? fetched;
  const value = result.status === "ready" ? result.value : null;
  const page = verifiedPage(value);
  const { renderStatements, drawer } = useFindingStatements(windows, report, page);

  const published = useMemo(
    () => nativePublishedPage(page?.published ?? [], filterArea),
    [page?.published, filterArea],
  );

  if (value && "published_view" in value) {
    const scope = { connection, resource, windows, report, area: initialArea };
    if (showCatalog && value.published_view === "schema") {
      const { schema, limitations } = value.data;
      return (
        <div className="published-stack">
          <SchemaExplorer catalog={schema} />
          <ReadDetails reasons={limitations} />
          <VerifiedDetails windows={windows} range={report} view="schema">
            {(verified) => (
              <>
                {verified.telemetry?.schema && <SchemaExplorer catalog={verified.telemetry.schema} />}
                <WindowNotes data={verified} />
              </>
            )}
          </VerifiedDetails>
        </div>
      );
    }
    if (purpose === "answers" && value.published_view === "advisors") {
      return (
        <>
          <Advisors
            report={value.data}
            refreshing={result.refreshing}
            renderStatements={renderStatements}
          >
            <WindowContents {...scope} purpose="verified-answers" />
          </Advisors>
          {drawer}
        </>
      );
    }
  }
  if (!page)
    return (
      <StateMessage
        view={showCatalog ? "schema" : "answers"}
        retry={result.retry}
        error={result.status === "error" ? result.message : undefined}
      />
    );

  const AreaIcon =
    filterArea === "schema"
      ? TableProperties
      : filterArea === "operations"
        ? SlidersHorizontal
        : Layers3;

  if (showCatalog && page.telemetry?.schema) {
    return <SchemaExplorer catalog={page.telemetry.schema} />;
  }

  return (
    <div className="published-stack">
      {result.refreshing && <ReadProgress />}
      <section className="panel published-panel">
        <header className="panel-head fleet-panel-head">
          {!inspecting && (
            <div className="panel-head-copy">
              <h2 className="icon-heading">
                <AreaIcon size={18} />
                {w.published}
              </h2>
              {(published.findings.length > 0 || published.changes.length > 0) && (
                <small>
                  {w.publishedFindings} {quantity(published.findings.length)}
                  {published.high > 0 && (
                    <>
                      {" "}
                      · {w.publishedHigh} {quantity(published.high)}
                    </>
                  )}
                  {" · "}
                  {w.advisorChanges} {quantity(published.changes.length)}
                </small>
              )}
            </div>
          )}

          <div className="fleet-controls">
            <div className="switcher" role="group" aria-label={w.published}>
              <button
                type="button"
                aria-pressed={filterArea === "changes"}
                onClick={() => setFilterArea("changes")}
              >
                {w.publishedAll}
              </button>
              <button
                type="button"
                aria-pressed={filterArea === "schema"}
                onClick={() => setFilterArea("schema")}
              >
                {w.publishedSchema} ({quantity(published.totals.schema)})
              </button>
              <button
                type="button"
                aria-pressed={filterArea === "operations"}
                onClick={() => setFilterArea("operations")}
              >
                {w.operations} ({quantity(published.totals.operations)})
              </button>
            </div>
            <span className="case-meta-pill">
              {stamp(report.from)} – {stamp(report.until)}
            </span>
          </div>
        </header>

        <div className="published-body">
          {page.published.length === 0 ? (
            <EmptyResult
              icon={AreaIcon}
              title={page.discovery_complete ? w.emptyAnalysis : w.incompleteRead}
              range={report}
            />
          ) : (
            <>
              <PublishedAnalysis
                page={published}
                scope={{ resource, connection }}
                renderStatements={renderStatements}
              />
              {drawer}
              <WindowNotes data={page} />
            </>
          )}
        </div>

        {(page.next || cursors.length > 1) && (
          <footer className="table-foot">
            <span>
              {w.pages} {cursors.length}
            </span>
            <div>
              <button
                type="button"
                className="button"
                disabled={result.refreshing || cursors.length === 1}
                onClick={() => setPagination({ key, cursors: cursors.slice(0, -1) })}
              >
                <ChevronLeft size={14} />
                {w.prev}
              </button>
              <button
                type="button"
                className="button"
                disabled={result.refreshing || !page.next}
                onClick={() => {
                  if (page.next) setPagination({ key, cursors: [...cursors, page.next] });
                }}
              >
                {w.next}
                <ChevronRight size={14} />
              </button>
            </div>
          </footer>
        )}
      </section>
    </div>
  );
}
