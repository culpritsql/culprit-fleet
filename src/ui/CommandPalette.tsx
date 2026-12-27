import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ToolDialog } from "./ToolDialog";
import "./quick-jump.css";
import {
  Activity,
  Command,
  Database,
  Globe2,
  Languages,
  Layers3,
  Palette,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import {
  archiveUrl,
  investigationUrl,
  navigate,
  regionsUrl,
  sectionUrl,
  type Section,
} from "./navigation";
import { THEMES, setThemeChoice } from "./themes";
import { LOCALES, setLocale, useLocale, w } from "./i18n";
import type { WarehouseConnectionRef } from "./api";
import type { DatabaseDestination } from "./databaseDirectory";

export interface PaletteDemoScenario {
  label: string;
  detail: string;
  href: string;
}

interface Item {
  id: string;
  group: string;
  label: string;
  detail?: string;
  icon: typeof Database;
  run: () => void;
}

type PaletteProps = {
  connections: WarehouseConnectionRef[];
  regions: Record<string, string>;
  knownResources: DatabaseDestination[];
  investigating: boolean;
  demoScenarios?: PaletteDemoScenario[];
};

export function CommandPalette(props: PaletteProps) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const canOpen = () => !document.querySelector("dialog[open]");
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
      if (event.isComposing || event.repeat || (!open && !canOpen())) return;
      event.preventDefault();
      setOpen(!open);
    };
    const onOpenEvent = () => {
      if (canOpen()) setOpen(true);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("open-command-palette", onOpenEvent);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("open-command-palette", onOpenEvent);
    };
  }, [open]);
  return open ? <Destinations {...props} onClose={() => setOpen(false)} /> : null;
}

function Destinations({
  connections,
  regions,
  knownResources,
  investigating,
  demoScenarios,
  onClose,
}: PaletteProps & { onClose: () => void }) {
  const locale = useLocale();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();
  const highlighted = useRef<HTMLButtonElement>(null);
  const items = useMemo<Item[]>(() => {
    void locale;
    const sectionItems: { key: Section; label: string }[] = [
      { key: "incident", label: w.progress },
      { key: "resources", label: w.resourcesTab },
      { key: "workload", label: w.workloadTopSql },
      { key: "schema", label: w.schema },
      { key: "timeline", label: w.timeline },
    ];
    const list: Item[] = [];
    for (const demo of demoScenarios ?? []) {
      list.push({
        id: "demo:" + demo.label,
        group: w.showcaseScenarios,
        label: demo.label,
        detail: demo.detail,
        icon: Sparkles,
        run: () => navigate(demo.href),
      });
    }
    if (connections.length > 1) {
      list.push({
        id: "nav:regions",
        group: w.navigation,
        label: w.regionalFleetsOverview,
        detail: String(connections.length),
        icon: Globe2,
        run: () => navigate(regionsUrl()),
      });
    }
    for (const conn of connections) {
      list.push({
        id: "archive:" + conn.name,
        group: w.archive,
        label: conn.name,
        detail: regions[conn.name] ? `${regions[conn.name]} · ${w.openFleet}` : w.openFleet,
        icon: Layers3,
        run: () => navigate(archiveUrl(conn.name)),
      });
    }
    for (const db of knownResources) {
      list.push({
        id: JSON.stringify(["database", db.archive, db.selector]),
        group: w.databasesGroup,
        label: db.name,
        detail: [db.engine.toUpperCase(), db.environment, db.archive.name].filter(Boolean).join(" · "),
        icon: Database,
        run: () => navigate(investigationUrl(db.archive, db.selector, db.around, "incident")),
      });
    }
    if (investigating) {
      for (const sec of sectionItems) {
        list.push({
          id: "sec:" + sec.key,
          group: w.currentDbViews,
          label: sec.label,
          icon: Activity,
          run: () => navigate(sectionUrl(sec.key)),
        });
      }
    }
    for (const theme of THEMES) {
      list.push({
        id: "theme:" + theme.id,
        group: w.appearanceGroup,
        label: `${w.theme}: ${theme.label}`,
        detail: theme.tagline,
        icon: Palette,
        run: () => setThemeChoice(theme.id),
      });
    }
    for (const loc of LOCALES) {
      list.push({
        id: "lang:" + loc.code,
        group: w.language,
        label: `${w.language}: ${loc.nativeName}`,
        detail: loc.nativeName !== loc.englishName ? loc.englishName : undefined,
        icon: Languages,
        run: () => setLocale(loc.code),
      });
    }
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q) ||
        (item.detail?.toLowerCase().includes(q) ?? false),
    );
  }, [connections, regions, knownResources, investigating, demoScenarios, query, locale]);

  const selected = Math.min(active, items.length - 1);
  useLayoutEffect(() => {
    highlighted.current?.scrollIntoView({ block: "nearest" });
  }, [selected, query, items.length]);

  function choose(item: Item) {
    onClose();
    item.run();
  }

  return (
    <ToolDialog className="palette-modal" label={w.commandPalette} onClose={onClose}>
      <div className="palette-search">
        <Search size={16} aria-hidden />
        <input
          role="combobox"
          value={query}
          placeholder={w.searchJumpPlaceholder}
          aria-label={w.jumpSearch}
          aria-controls={listId}
          aria-expanded
          aria-autocomplete="list"
          aria-activedescendant={selected >= 0 ? listId + "-" + selected : undefined}
          autoComplete="off"
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || selected < 0) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              setActive(Math.min(items.length - 1, Math.max(0, selected + step)));
            } else if (event.key === "Enter") {
              event.preventDefault();
              choose(items[selected]);
            }
          }}
        />
        <button type="button" className="icon-button" aria-label={w.jumpClose} onClick={onClose}>
          <X size={15} />
        </button>
      </div>
      <div id={listId} className="palette-results" role="listbox" aria-label={w.navigation}>
        {items.map((item, index) => {
          const Icon = item.icon;
          const current = index === selected;
          return (
            <div key={item.id} role="presentation">
              {item.group !== items[index - 1]?.group && (
                <div className="palette-group" role="presentation">
                  {item.group}
                </div>
              )}
              <button
                type="button"
                role="option"
                key={item.id}
                tabIndex={-1}
                id={listId + "-" + index}
                ref={current ? highlighted : undefined}
                className="palette-item"
                aria-selected={current}
                data-active={current}
                onPointerMove={(event) => {
                  if (!current && event.pointerType === "mouse") setActive(index);
                }}
                onClick={() => choose(item)}
              >
                <Icon size={15} aria-hidden />
                <span className="palette-item-label">{item.label}</span>
                {item.detail && <small>{item.detail}</small>}
              </button>
            </div>
          );
        })}
      </div>
      {!items.length && (
        <p className="palette-empty" role="status">
          {w.noPaletteMatches}
        </p>
      )}
      <footer className="palette-foot">
        <span>
          <Command size={12} aria-hidden />
          {w.paletteFootHint}
        </span>
      </footer>
    </ToolDialog>
  );
}
