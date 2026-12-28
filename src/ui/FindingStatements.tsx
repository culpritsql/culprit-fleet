import { ArrowUpRight, CodeXml } from "lucide-react";
import type { ReactNode } from "react";
import type { WarehouseWindowReport } from "../../vendor/culprit/app/src/gen/WarehouseWindowReport";
import { queryOnlyLinks, statementOf, statementVerdict } from "./caseFacts";
import { w } from "./i18n";
import type { InvestigationScope } from "./investigationReads";
import type { ArchiveRange } from "./navigation";
import type { FindingStatements } from "./publishedPages";
import { useStatementInspector, type FindingInspection } from "./StatementInspector";
import { findingStatementActions } from "./findingStatementActions";
import "./finding-statements.css";

export type RenderStatements = (statements?: FindingStatements) => ReactNode;

type StatementLink = FindingInspection & { preview: string };

function statementLinks({ status, entries }: FindingStatements, range: ArchiveRange) {
  return findingStatementActions(entries, range).map(({ item, label, target }): StatementLink => {
    const statement = statementOf(item);
    const { sql, history } = statement;
    const representative =
      history?.kind === "recorded" &&
      (history.family.members.length > 1 || !!history.family.omitted);
    const role = statementVerdict(status, item).label;
    const preview = sql.state === "available" ? (label || sql.text).trim() : "";
    const queries = queryOnlyLinks(statement);
    const plan = target?.link === "measured" ? undefined : target?.identity;
    const query = plan?.query ?? (queries.length === 1 ? queries[0] : undefined);
    const name = query ? w.statement + " " + query.query_id : w.statement;
    const title = plan ? name + " · " + w.planId + " " + plan.plan_id : name;
    return { kind: "finding", target, sql, role, preview, title, representative };
  });
}

function StatementButton({
  link,
  inspect,
}: {
  link: StatementLink;
  inspect: (selection: FindingInspection) => void;
}) {
  const action = !link.target
    ? w.inspectSql
    : link.target.link === "measured"
      ? w.inspectSqlHistory
      : w.inspectSqlPlan;
  return (
    <button
      type="button"
      className="finding-statement"
      aria-label={[action, link.title, link.role].join(" · ")}
      onClick={() => inspect(link)}
    >
      <span className="finding-statement-meta">
        <CodeXml size={15} aria-hidden />
        <strong>{link.title}</strong>
        <span>{link.role}</span>
      </span>
      {link.preview && <code>{link.preview}</code>}
      <span className="finding-statement-action">
        {action}
        <ArrowUpRight size={14} aria-hidden />
      </span>
    </button>
  );
}

export function useFindingStatements(
  windows: InvestigationScope["windows"],
  range: ArchiveRange,
  native: WarehouseWindowReport | null,
) {
  const { inspect, drawer } = useStatementInspector(windows, native);
  const renderStatements: RenderStatements = (statements) => {
    if (!statements) return null;
    const links = statementLinks(statements, range);
    if (!links.length) return null;
    return (
      <div className="finding-statements">
        {links.map((link, index) => (
          <StatementButton key={index} link={link} inspect={inspect} />
        ))}
      </div>
    );
  };
  return { renderStatements, drawer };
}
