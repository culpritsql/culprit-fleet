import { w } from "../i18n";

export function waitClassLabel(name: string) {
  if (name === "unclassified") return w.sqlUnknown;
  if (name === "io") return "I/O";
  if (name === "cpu" || name === "rpc") return name.toUpperCase();
  return name.slice(0, 1).toUpperCase() + name.slice(1);
}
