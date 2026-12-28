import { useMemo, useState } from "react";
import { ChevronRight, Fingerprint } from "lucide-react";
import type { ArchiveScope } from "./api";
import type { DerivedIncident } from "./archiveTypes";
import { caseEvidence } from "./caseFacts";
import { Evidence } from "./Evidence";
import { evidenceKey, evidenceLabel } from "./evidenceIdentity";
import { w } from "./i18n";
import { quantity } from "./shared";

export function CaseEvidence({
  incident,
  connection,
  resource,
}: ArchiveScope & { incident: DerivedIncident }) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const originals = useMemo(() => {
    const refs = [incident.revision_reference, ...caseEvidence(incident.case)];
    return new Map(refs.map((ref) => [evidenceKey(ref), ref]));
  }, [incident]);
  const selected = selectedKey ? originals.get(selectedKey) : undefined;

  return (
    <footer className="case-provenance-strip">
      <div className="provenance-strip-head">
        <span className="provenance-strip-title">
          <Fingerprint size={13} />
          <strong>
            {w.orig} ({quantity(originals.size)})
          </strong>
        </span>
      </div>
      <div className="evidence-chip-grid">
        {Array.from(originals, ([key, ref]) => {
          const isSel = selectedKey === key;
          return (
            <button
              type="button"
              key={key}
              data-evidence-key={key}
              className="evidence-button"
              data-selected={Boolean(isSel)}
              onClick={() => setSelectedKey(isSel ? null : key)}
            >
              <span>
                <strong>{ref.stream}</strong>
                <small>{evidenceLabel(ref)}</small>
              </span>
              <ChevronRight
                size={14}
                className={isSel ? "select-chevron rotated" : "select-chevron"}
              />
            </button>
          );
        })}
      </div>
      {selected && (
        <Evidence
          key={selectedKey}
          reference={selected}
          connection={connection}
          resource={resource}
        />
      )}
    </footer>
  );
}
