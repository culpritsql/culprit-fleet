import type { Overview } from "../api";
import type { WarehouseFleetReport } from "../../../vendor/culprit/app/src/gen/WarehouseFleetReport";
import type { WarehouseFleetRow } from "../../../vendor/culprit/app/src/gen/WarehouseFleetRow";

export type OverviewRequest = {
  as_of: string;
  rows: Pick<WarehouseFleetRow, "resource_id" | "selector">[];
};

export function overview(request: OverviewRequest, rows: WarehouseFleetReport["rows"]): Overview {
  const data = rows.filter((row) =>
    request.rows.some(
      (selected) =>
        row.resource_id === selected.resource_id &&
        row.selector.database === selected.selector.database &&
        row.selector.namespace_id === selected.selector.namespace_id,
    ),
  );
  return {
    published_view: "overview",
    data: data.map((row) => ({
      selector: row.selector,
      resource_id: row.resource_id,
      at: row.latest_collected_until ?? undefined,
      telemetry: row.telemetry ?? undefined,
      episodes: {
        active: row.active_incidents,
        uncertain: row.uncertain_incidents,
        complete: true,
      },
    })),
  };
}
