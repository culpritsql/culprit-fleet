import type { DerivedIncident } from "./archiveTypes";
import { w } from "./i18n";
import { openBeforeWindow } from "./incidentEpisodes";

type Observation = Pick<DerivedIncident["entry"], "lifecycle" | "last_seen_at">;

export function incidentStatus(entry: Observation, from: string) {
  switch (entry.lifecycle) {
    case "active":
      return openBeforeWindow(entry, from) ? w.openBeforeWindow : w.ongoingIncident;
    case "uncertain":
      return w.unconfirmedStatus;
    case "resolved":
      return w.recovered;
    case "no-longer-observed":
      return w.incidentNoLongerObserved;
    case "not-followed":
      return w.incidentNotFollowed;
    case "happened":
      return w.incidentHappened;
  }
}
