import type { ArchivePage, RankingSection, Rankings } from "./publishedPages";

// A statement shared by several execution populations travels once. Resolve
// the response-local table here, before caching, sorting or opening a drawer.
type StatementText = Pick<RankingSection, "source"> & { id: string; text: string };
type SectionReply = RankingSection & { statement_indexes?: Record<string, number> };
export type RankingsReply = Omit<Rankings, "sections"> & {
  sections: SectionReply[];
  statement_texts?: StatementText[];
};

export type WindowReply =
  | Exclude<ArchivePage, { published_view: "workload" }>
  | { published_view: "workload"; database_name?: string; data: RankingsReply };

function resolveSection(
  { statement_indexes: indexes, ...section }: SectionReply,
  texts: StatementText[],
): RankingSection | null {
  if (!indexes) return section;
  const queries = [];
  for (const query of section.queries) {
    if (!Object.hasOwn(indexes, query.id)) {
      queries.push(query);
      continue;
    }
    const index = indexes[query.id];
    const entry = texts[index];
    if (
      query.text !== "" ||
      !Number.isSafeInteger(index) ||
      entry?.source !== section.source ||
      entry.id !== query.id ||
      typeof entry.text !== "string"
    ) {
      return null;
    }
    queries.push({ ...query, text: entry.text });
  }
  return { ...section, queries };
}

export function decodeWindow(reply: WindowReply): ArchivePage | null {
  if (!("published_view" in reply) || reply.published_view !== "workload") return reply;
  const { statement_texts: texts = [], sections: populations, ...summary } = reply.data;
  const sections: RankingSection[] = [];
  for (const population of populations) {
    const section = resolveSection(population, texts);
    if (!section) return null;
    sections.push(section);
  }
  return { ...reply, data: { ...summary, sections } };
}
