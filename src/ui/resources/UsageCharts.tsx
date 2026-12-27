import { Activity, Cpu, GitBranch, HardDrive, Server } from "lucide-react";
import { AxisTimes } from "../SessionActivity";
import { w } from "../i18n";
import { resourceCeiling, resourcePercent } from "../resourceMeasurements";
import { stamp } from "../shared";
import type { ResourceMetric, ResourceSeries } from "./measurements";

const cards = {
  cpu_pct: { title: "resourceCpu", color: "series-cpu", icon: Cpu },
  memory_pct: { title: "resourceMemory", color: "series-mem", icon: Server },
  data_io_pct: { title: "fleetIO", color: "series-io", icon: HardDrive },
  log_write_pct: { title: "resourceLog", color: "series-log", icon: GitBranch },
  workers_pct: { title: "resourceWorker", color: "series-workers", icon: Activity },
} as const;

type Chart = { metric: ResourceMetric; series: ResourceSeries };
const plot = { left: 2, right: 298, top: 8, bottom: 76 } as const;

function plotRuns({ first, latest, runs }: ResourceSeries, ceiling: number) {
  const span = latest.ms - first.ms;
  const width = plot.right - plot.left;
  const height = plot.bottom - plot.top;
  return runs.map((run) =>
    run.map(({ ms, value }) => ({
      x: plot.left + width * (span > 0 ? (ms - first.ms) / span : 0.5),
      y: plot.bottom - (Math.max(0, value) / ceiling) * height,
    })),
  );
}

function AreaPlot({ series, color }: { series: ResourceSeries; color: string }) {
  const ceiling = resourceCeiling(series.peak);
  const runs = plotRuns(series, ceiling);
  return (
    <div className="resource-plot">
      <div className="resource-axis">
        <span>{resourcePercent(ceiling)}</span>
        <span>0%</span>
      </div>
      <svg
        viewBox="0 0 300 80"
        preserveAspectRatio="none"
        className={`resource-area-svg ${color}`}
        aria-hidden="true"
      >
        <line x1="0" y1="8" x2="300" y2="8" className="lane-mid-line" />
        <line x1="0" y1="42" x2="300" y2="42" className="lane-mid-line" />
        {runs.map((run, index) => {
          if (run.length === 1)
            return (
              <circle
                key={index}
                cx={run[0].x}
                cy={run[0].y}
                r="2"
                className="area-stroke"
                fill="none"
              />
            );
          const points = run.map((pt) => pt.x.toFixed(1) + "," + pt.y.toFixed(1)).join(" ");
          const fill = `${run[0].x},${plot.bottom} ${points} ${run[run.length - 1].x},${plot.bottom}`;
          return (
            <g key={index}>
              <polygon points={fill} className="area-fill" />
              <polyline points={points} fill="none" className="area-stroke" />
            </g>
          );
        })}
      </svg>
      <div className="resource-time">
        <AxisTimes from={series.first.at} until={series.latest.at} />
      </div>
    </div>
  );
}

function UsageCard({ metric, series }: Chart) {
  const { title, color, icon: Icon } = cards[metric];
  return (
    <article className="panel resource-chart-card">
      <header>
        <span className="resource-card-title">
          <Icon size={15} />
          {w[title]}
        </span>
        <strong title={w.last + " · " + stamp(series.latest.at)}>
          {resourcePercent(series.latest.value)}
        </strong>
      </header>
      <div className="resource-stat-row">
        <span>
          {w.resourceAverage} {resourcePercent(series.avg)}
        </span>
        <span>
          {w.activityPeak} {resourcePercent(series.peak)}
        </span>
      </div>
      <AreaPlot series={series} color={color} />
    </article>
  );
}

export function UsageCharts({ charts }: { charts: Chart[] }) {
  return (
    <section className="resource-cards-grid">
      {charts.map((chart) => (
        <UsageCard key={chart.metric} {...chart} />
      ))}
    </section>
  );
}
