import { useEffect, useRef, useState } from "react";
import { PRESETS, type InvestigationClock, type Preset } from "./investigationClock";
import { ChevronDown, Clock3 } from "lucide-react";
import { getClockZone } from "./clock";
import { navigate, rangeUrl, type ArchiveRange } from "./navigation";
import { getLocaleSpec, w } from "./i18n";

function inputTime(iso: string) {
  return new Date(iso).toISOString().replace(/Z$/, "");
}

export function clockRange(range: Pick<ArchiveRange, "from" | "until">) {
  const local = getClockZone() === "local";
  return new Intl.DateTimeFormat(getLocaleSpec().htmlLang, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: local ? undefined : "UTC",
    timeZoneName: "short",
  }).formatRange(new Date(range.from), new Date(range.until));
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  if (ms < 60_000) return Math.max(1, Math.round(ms / 1000)) + "s";
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem ? `${h}h ${rem}m` : `${h}h`;
}

export function RangeSelection({ range, clock }: { range: ArchiveRange; clock: InvestigationClock }) {
  const [from, setFrom] = useState(() => inputTime(range.from));
  const [until, setUntil] = useState(() => inputTime(range.until));
  const [cutoff, setCutoff] = useState(() => inputTime(range.recorded_before));
  const [error, setError] = useState("");
  const detailsRef = useRef<HTMLDetailsElement>(null);

  function resetEditor() {
    setError("");
    setFrom(inputTime(range.from));
    setUntil(inputTime(range.until));
    setCutoff(inputTime(range.recorded_before));
  }

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (detailsRef.current?.open && !detailsRef.current.contains(e.target as Node)) {
        detailsRef.current.open = false;
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && detailsRef.current?.open) {
        detailsRef.current.open = false;
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  const spanMs = Date.parse(range.until) - Date.parse(range.from);
  const durationLabel = formatDuration(spanMs);

  function zoomOut() {
    const end = Date.parse(range.recorded_before);
    const extension = Math.max(spanMs, 15 * 60_000) / 2;
    const bounds = {
      from: new Date(Date.parse(range.from) - extension).toISOString(),
      until: new Date(Math.min(Date.parse(range.until) + extension, end)).toISOString(),
      recorded_before: range.recorded_before,
    };
    if (bounds.from < bounds.until) {
      if (detailsRef.current) detailsRef.current.open = false;
      navigate(rangeUrl(bounds), { preserveScroll: true });
    }
  }

  return (
    <details className="range-control" ref={detailsRef}>
      <summary
        onClick={() => {
          if (!detailsRef.current?.open) resetEditor();
        }}
      >
        <Clock3 size={14} className="range-icon" />
        <span className="range-summary-text">
          {clock.preset ? w.lastWindow.replace("{duration}", clock.preset) : clockRange(range)}
        </span>
        {!clock.preset && durationLabel && <span className="range-duration-pill">{durationLabel}</span>}
        <ChevronDown size={13} className="select-chevron" />
      </summary>
      <form
        className="range-edit panel"
        onSubmit={(event) => {
          event.preventDefault();
          const bounds = {
            from: new Date(from + "Z").toISOString(),
            until: new Date(until + "Z").toISOString(),
            recorded_before: new Date(cutoff + "Z").toISOString(),
          };
          if (bounds.from >= bounds.until) {
            setError(w.invalidRange);
            return;
          }
          setError("");
          if (detailsRef.current) detailsRef.current.open = false;
          navigate(rangeUrl(bounds), { preserveScroll: true });
        }}
      >
        <div className="range-presets">
          <span className="range-presets-label">{w.quickWindow}</span>
          <div className="range-preset-chips">
            {(Object.keys(PRESETS) as Preset[]).map((preset) => (
              <button
                type="button"
                key={preset}
                className="chip"
                aria-pressed={clock.preset === preset}
                onClick={() => {
                  if (detailsRef.current) detailsRef.current.open = false;
                  clock.select(preset);
                }}
              >
                {w.lastWindow.replace("{duration}", preset)}
              </button>
            ))}
            <button type="button" className="chip" onClick={zoomOut}>
              {w.zoomOut}
            </button>
          </div>
        </div>
        <label>
          {w.from_utc}
          <input
            type="datetime-local"
            step="any"
            value={from}
            required
            onChange={(e) => setFrom(e.target.value)}
          />
        </label>
        <label>
          {w.until}
          <input
            type="datetime-local"
            step="any"
            value={until}
            required
            onChange={(e) => setUntil(e.target.value)}
          />
        </label>
        <label>
          {w.cutoff}
          <input
            type="datetime-local"
            step="any"
            value={cutoff}
            required
            onChange={(e) => setCutoff(e.target.value)}
          />
        </label>
        <button className="button button-accent range-submit">{w.apply}</button>
        {error && (
          <p role="alert" className="range-error">
            {error}
          </p>
        )}
      </form>
    </details>
  );
}
