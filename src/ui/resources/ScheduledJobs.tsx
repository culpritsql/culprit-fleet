import { CalendarClock } from "lucide-react";
import type { JobEntryRow } from "../../../vendor/culprit/app/src/gen/JobEntryRow";
import type { WindowJobsPoint } from "../../../vendor/culprit/app/src/gen/WindowJobsPoint";
import { ReadDetails } from "../ReportState";
import { MetricChips } from "./ResourcePanel";

function Job({ job }: { job: JobEntryRow }) {
  const failed = job.state === "failed";
  return (
    <div className={`ops-subcard ${failed ? "ops-subcard-danger" : ""}`}>
      <div className="ops-subcard-top">
        <strong>{job.entry.title.text}</strong>
        {job.state && (
          <span className={failed ? "status danger" : "status observed"}>
            <i />
            {job.state[0].toUpperCase() + job.state.slice(1)}
          </span>
        )}
      </div>
      <p>{job.entry.explanation.text}</p>
      <MetricChips items={job.metrics} />
    </div>
  );
}

export function ScheduledJobs({ section }: { section: WindowJobsPoint["section"] }) {
  const { header, rows } = section;
  return (
    <section className="panel">
      <header className="panel-head">
        <div className="panel-head-copy">
          <h2 className="icon-heading">
            <CalendarClock size={18} />
            {header.title.text || "Scheduled & background jobs"}
          </h2>
          <small>
            {header.status}
            {header.observed_rows != null && ` · ${header.observed_rows} observed`}
          </small>
          <ReadDetails reasons={header.limitations.map((item) => item.text)} />
        </div>
      </header>
      <div className="ops-cards-grid">
        {rows.map((job) => (
          <Job key={job.observation_key} job={job} />
        ))}
      </div>
    </section>
  );
}
