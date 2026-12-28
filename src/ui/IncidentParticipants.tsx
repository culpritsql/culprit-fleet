import { LazySql } from "./viewers";
import { Suspense, type ReactNode } from "react";
import { ArrowUpRight, Network } from "lucide-react";
import type { DerivedStatement } from "../../vendor/culprit/app/src/gen/DerivedStatement";
import type { DerivedCase, Participant, ParticipantStatement, QueryStat } from "./archiveTypes";
import {
  attribution,
  queryOnlyLinks,
  participantName,
  statementOf,
  statementVerdict,
  workloadIndex,
} from "./caseFacts";
import { w } from "./i18n";
import { formatDurationMs, stamp } from "./shared";

type Inspector = {
  planLinks?: (statement: DerivedStatement) => ReactNode;
  workloadQueries?: QueryStat[];
  onInspectIndex?: (index: number) => void;
};

const words = (value: string) => value.replaceAll("-", " ");

function statementNote(item: ParticipantStatement) {
  switch (item.kind) {
    case "responsible": {
      const { proof } = item.statement;
      return proof.kind === "statement-transaction"
        ? `Statement transaction · ${words(proof.basis)}`
        : words(proof.kind);
    }
    case "disputed":
      return "Conflicting evidence names another statement for the same wait.";
    case "supported":
      return item.support.map(({ why }) => words(why.kind)).join(" · ");
    case "in-ring":
      return "This request both waited and blocked another request in the cycle.";
    case "in-line":
      return "This request waited while others queued behind it.";
  }
}

function History({ history }: Pick<DerivedStatement, "history">) {
  if (!history) return null;
  switch (history.kind) {
    case "exact":
      return (
        <p className="query-role-note">
          Query {history.query.query_id}
          {history.plans.map(({ identity, link }) => (
            <span key={identity.plan_id}>
              {" "}
              · {link} plan {identity.plan_id}
            </span>
          ))}
        </p>
      );
    case "recorded":
      return (
        <p className="query-role-note">
          Recorded queries · {history.family.members.map((m) => m.query.query_id).join(", ")}
          {history.family.omitted && ` · ${history.family.omitted.members} more`}
          {history.family.basis === "query-hash-only" && " · grouped by hash only"}
        </p>
      );
    case "no-match":
      return <p className="query-role-note">No match in the query history read.</p>;
    default:
      return (
        <p className="query-role-note">
          {history.queries.length + history.omitted_queries} possible matches in query history.
        </p>
      );
  }
}

type CaseInspector = Inspector & { status: DerivedCase["status"] };

function Statement({
  status,
  statement,
  item,
  workloadQueries = [],
  onInspectIndex,
  planLinks,
}: CaseInspector & { statement: DerivedStatement; item?: ParticipantStatement }) {
  const { kind, label } = statementVerdict(status, item);
  const tone = kind === "responsible" ? "culprit" : kind === "suffered" ? "affected" : "candidate";
  const queries = queryOnlyLinks(statement);
  const { sql, code, history } = statement;
  const note = item && statementNote(item);
  const batch = code?.content.kind === "batch" ? code.content.text : null;
  return (
    <div className={`query query-${tone}`} data-statement-kind={kind}>
      <div className="query-card-bar">
        <span className={`query-role-tag role-${tone}`}>{label}</span>
        {planLinks?.(statement)}
        {onInspectIndex &&
          queries.map((query) => {
            const index = workloadIndex(query, workloadQueries);
            if (index === undefined) return null;
            return (
              <button
                type="button"
                className="chip query-inspect-btn"
                key={index}
                onClick={() => onInspectIndex(index)}
              >
                <Network size={12} />
                <span>
                  {workloadQueries[index].plan
                    ? "Inspect SQL & execution plan"
                    : "Inspect in Top SQL"}
                  {queries.length > 1 && ` · Query ${query.query_id}`}
                </span>
                <ArrowUpRight size={12} />
              </button>
            );
          })}
      </div>
      {note && <p className="query-role-note">{note}</p>}
      {statement.object && <p>{statement.object}</p>}
      {sql.state === "available" ? (
        <>
          <Suspense fallback={<code>{sql.text}</code>}>
            <LazySql text={sql.text} pretty />
          </Suspense>
          {sql.is_cut && <small>Partial SQL</small>}
        </>
      ) : (
        <code className="sql-unavailable-pill">
          {w.noPayload} · {words(sql.reason)}
        </code>
      )}
      {batch?.state === "available" && (
        <details>
          <summary>Request batch</summary>
          <pre>{batch.text}</pre>
        </details>
      )}
      {code?.content.kind === "module" && (
        <p>Module · {code.content.name ?? code.content.object.id}</p>
      )}
      {statement.observed_at && <p className="query-role-note">{stamp(statement.observed_at)}</p>}
      {statement.inner_lock?.kind === "call" && (
        <p>The lock was taken inside this call. The inner statement is unknown.</p>
      )}
      {statement.inner_lock?.kind === "unnamed" && (
        <p>This request locked {statement.inner_lock.object} indirectly.</p>
      )}
      {statement.text_from && (
        <p>Statement text captured earlier at {stamp(statement.text_from.read_at)}</p>
      )}
      <History history={history} />
    </div>
  );
}

function ParticipantDetail({ actor, ...inspector }: CaseInspector & { actor: Participant }) {
  const name = [participantName(actor), actor.client?.application].filter(Boolean).join(" · ");
  return (
    <div className="case-section">
      <strong>{name}</strong>
      {actor.roles.map(({ roles, when }, index) => (
        <p key={index} className="query-role-note">
          {roles.map(words).join(" · ")}
          {when.kind === "look" && ` · ${stamp(when.at)}`}
          {when.kind === "measured" && ` · ${stamp(when.from)} – ${stamp(when.until)}`}
        </p>
      ))}
      {actor.unseen && (
        <p className="muted">
          {typeof actor.unseen === "string"
            ? words(actor.unseen)
            : words(Object.keys(actor.unseen)[0]!)}
        </p>
      )}
      {actor.statements.map((item, index) => (
        <Statement key={index} item={item} statement={statementOf(item)} {...inspector} />
      ))}
      {actor.narrowed.map((group, index) => (
        <div key={index}>
          <p>
            Statements on {group.object} · {group.checked} checked
          </p>
          {group.statements.map((statement, i) => (
            <Statement key={i} statement={statement} {...inspector} />
          ))}
        </div>
      ))}
      {actor.unproven.map(({ reason }, index) => (
        <p key={index} className="muted">
          Attribution limited · {words(reason.kind)}
          {reason.kind === "refused" && ` · ${words(reason.refusal.kind)}`}
          {reason.kind === "read-stopped" && ` · ${words(reason.stop)}`}
        </p>
      ))}
    </div>
  );
}

function Waits({ participants }: Pick<DerivedCase, "participants">) {
  const names = new Map(participants.entries.map((actor) => [actor.id, participantName(actor)]));
  return (
    <>
      {participants.edges.map((edge, index) => (
        <p key={index}>
          {names.get(edge.waiter) ?? edge.waiter} waited for{" "}
          {edge.blocker.kind === "participant"
            ? (names.get(edge.blocker.id) ?? edge.blocker.id)
            : "an unknown blocker"}
          {" · "}
          {[
            words(edge.basis),
            edge.wait_type,
            edge.object,
            edge.index,
            edge.elapsed_ms != null && formatDurationMs(Number(edge.elapsed_ms)),
            stamp(edge.observed_at),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ))}
      {participants.shared_waits.map((wait, index) => (
        <p key={index}>
          {wait.object ?? words(wait.waited_for.kind)} ·{" "}
          {wait.by_type.map((t) => `${t.waiters} × ${t.wait_type}`).join(", ")} ·{" "}
          {stamp(wait.observed_at)}
        </p>
      ))}
    </>
  );
}

/** Cases in published findings and incidents share the same collector verdict and evidence. */
export function IncidentParticipants({
  answer,
  ...inspector
}: Inspector & { answer: DerivedCase }) {
  const { participants, confidence, impact, claims } = answer;
  const omitted =
    participants.omitted_entries + participants.omitted_edges + participants.omitted_shared_waits;
  return (
    <section className="case-section" data-attribution={answer.status}>
      <div className="case-section mechanism-callout">
        <h3 className="case-section-heading">{w.mechanism}</h3>
        <strong>{answer.headline?.text ?? attribution[answer.status]}</strong>
        <p>
          {confidence.level} confidence · {attribution[answer.status]}
        </p>
        {confidence.reasons.map((reason, i) => (
          <p key={i}>{reason.text}</p>
        ))}
        {claims.map(({ kind, text }, i) => (
          <p key={i}>
            <strong>
              {kind === "supports"
                ? "Supporting evidence"
                : kind === "observed"
                  ? "Observed"
                  : "Hypothesis"}
            </strong>{" "}
            · {text.text}
          </p>
        ))}
        {impact.waiting && (
          <p>
            {impact.waiting.at_least && "At least "}
            {impact.waiting.requests} waiting · {stamp(impact.waiting.observed_at)}
            {impact.waiting.longest_ms != null &&
              ` · longest ${formatDurationMs(Number(impact.waiting.longest_ms))}`}
          </p>
        )}
        {participants.parts.map((part, i) => (
          <p key={i}>
            {[words(part.kind), part.name, part.object, part.value, words(part.proof.kind)]
              .filter(Boolean)
              .join(" · ")}
          </p>
        ))}
        {answer.machines?.said.map((message, i) => (
          <p key={i}>{message.text}</p>
        ))}
      </div>
      {participants.entries.length > 0 && <h3 className="case-section-heading">Participants</h3>}
      {participants.entries.map((actor) => (
        <ParticipantDetail key={actor.id} actor={actor} status={answer.status} {...inspector} />
      ))}
      <Waits participants={participants} />
      {omitted > 0 && <p className="muted">{omitted} participant or wait records omitted.</p>}
      {participants.omits_looks && <p className="muted">Some observations were omitted.</p>}
      {participants.shortens_texts && <p className="muted">Some statements were shortened.</p>}
    </section>
  );
}
