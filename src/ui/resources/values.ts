import { resourcePercent } from "../resourceMeasurements";

export const KiB = 1024;
const MiB = KiB ** 2;
const GiB = KiB ** 3;

export function gibibytes(bytes: number | null, digits = 1) {
  return bytes !== null && Number.isFinite(bytes) ? `${(bytes / GiB).toFixed(digits)} GiB` : "—";
}

export function allocationSize(bytes: number | null) {
  if (bytes === null) return "—";
  if (bytes >= GiB) return gibibytes(bytes, 2);
  if (bytes >= MiB) return `${(bytes / MiB).toFixed(1)} MiB`;
  return `${(bytes / KiB).toFixed(0)} KiB`;
}

export function percentage(part: number | null, total: number | null) {
  return part !== null && total !== null && total > 0 ? (100 * part) / total : null;
}

export function share(part: number | null, total: number) {
  const percent = percentage(part, total);
  return percent === null ? "—" : resourcePercent(percent);
}
