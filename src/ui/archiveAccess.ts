// The server enforces each grant on every read. Navigation uses the same
// selector pair when deciding which destinations and exports to offer.
import type { ArchiveAccess, PublishedResourceSelector } from "./api";

export function sameDatabase(a: PublishedResourceSelector, b: PublishedResourceSelector) {
  return a.namespace_id === b.namespace_id && a.database === b.database;
}

export function mayInspect(access: ArchiveAccess, selected: PublishedResourceSelector) {
  return (
    access.inspect_evidence ||
    access.resources.some((grant) => grant.inspect_evidence && sameDatabase(grant.selector, selected))
  );
}

export function mayExport(access: ArchiveAccess, selected: PublishedResourceSelector) {
  return (
    access.export_evidence ||
    access.resources.some((grant) => grant.export_evidence && sameDatabase(grant.selector, selected))
  );
}
