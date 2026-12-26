import { useMemo, useState } from "react";
import benchmarkResults from "../data/benchmark-results.ts";
import { codecColor, type BenchmarkResults, type CodecRow } from "../lib/benchmark-types.ts";
import { Formula } from "./Formula.tsx";

const results = benchmarkResults as BenchmarkResults;

type SortKey =
  | "rank"
  | "shortName"
  | "backend"
  | "avgFps"
  | "avgQuality"
  | "codecIndex"
  | "avgPsnrYuv"
  | "avgSsimY"
  | "avgBitrateMbps";

const SORT_COLUMNS: { key: SortKey; label: string; numeric: boolean }[] = [
  { key: "rank", label: "Rank", numeric: true },
  { key: "shortName", label: "Codec", numeric: false },
  { key: "backend", label: "Backend", numeric: false },
  { key: "avgFps", label: "AVG FPS", numeric: true },
  { key: "avgQuality", label: "AVG Quality", numeric: true },
  { key: "codecIndex", label: "Codec Index", numeric: true },
  { key: "avgPsnrYuv", label: "PSNR-YUV (dB)", numeric: true },
  { key: "avgSsimY", label: "SSIM-Y", numeric: true },
  { key: "avgBitrateMbps", label: "Bitrate (Mbps)", numeric: true },
];

function backendClass(row: CodecRow): "gpu" | "cpu" | "cli" {
  if (row.id === "wvc-gpu") return "gpu";
  if (row.id === "wvc-cpu") return "cpu";
  return "cli";
}

function sortValue(row: CodecRow, key: SortKey): number | string {
  if (key === "shortName" || key === "backend") return row[key].toLowerCase();
  return row[key];
}

const fmt = (value: number, digits: number): string =>
  value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** Searchable, filterable, sortable Codec Index table. */
export function CodecIndexTable() {
  const [query, setQuery] = useState("");
  const [family, setFamily] = useState<"all" | "wvc" | "external">("all");
  const [backend, setBackend] = useState<"all" | "gpu" | "cpu" | "cli">("all");
  const [sortKey, setSortKey] = useState<SortKey>("codecIndex");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = results.rows.filter((row) => {
      if (family === "wvc" && row.kind !== "wvc") return false;
      if (family === "external" && row.kind !== "external") return false;
      if (backend !== "all" && backendClass(row) !== backend) return false;
      if (!needle) return true;
      return [row.shortName, row.name, row.backend, row.id, row.notes]
        .join(" ")
        .toLowerCase()
        .includes(needle);
    });
    return filtered.sort((a, b) => {
      const va = sortValue(a, sortKey);
      const vb = sortValue(b, sortKey);
      let cmp: number;
      if (typeof va === "number" && typeof vb === "number") cmp = va - vb;
      else cmp = String(va).localeCompare(String(vb));
      if (cmp === 0) cmp = a.rank - b.rank;
      return sortDir === "asc" ? cmp : -cmp;
    });
  }, [query, family, backend, sortKey, sortDir]);

  const toggleSort = (key: SortKey) => {
    if (key === sortKey) {
      setSortDir((dir) => (dir === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      // Rank and text naturally read ascending first; performance stats descending.
      setSortDir(key === "rank" || key === "shortName" || key === "backend" ? "asc" : "desc");
    }
  };

  const toggleExpanded = (id: string) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const resetFilters = () => {
    setQuery("");
    setFamily("all");
    setBackend("all");
  };

  return (
    <div className="index-card">
      <div className="index-toolbar">
        <label className="search-field">
          <span className="sr-only">Search codecs</span>
          <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
            <path
              fill="currentColor"
              d="M8.5 3a5.5 5.5 0 1 1-3.4 9.84l-3.1 3.1-1.4-1.4 3.1-3.1A5.5 5.5 0 0 1 8.5 3Zm0 2a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z"
            />
          </svg>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search codec, backend or family…"
            aria-label="Search codecs"
          />
        </label>
        <label className="select-field">
          <span>Family</span>
          <select
            value={family}
            onChange={(event) => setFamily(event.target.value as typeof family)}
          >
            <option value="all">All codecs</option>
            <option value="wvc">WVC only</option>
            <option value="external">External codecs</option>
          </select>
        </label>
        <label className="select-field">
          <span>Backend</span>
          <select
            value={backend}
            onChange={(event) => setBackend(event.target.value as typeof backend)}
          >
            <option value="all">All backends</option>
            <option value="gpu">WebGPU</option>
            <option value="cpu">CPU</option>
            <option value="cli">CLI / FFmpeg</option>
          </select>
        </label>
        <output className="index-count" aria-live="polite">
          {rows.length} of {results.rows.length} codecs
        </output>
      </div>

      <div className="table-scroll">
        <table className="index-table">
          <caption className="sr-only">
            Codec Index ranking with sortable performance and quality statistics
          </caption>
          <thead>
            <tr>
              <th scope="col" className="col-expand">
                <span className="sr-only">Details</span>
              </th>
              {SORT_COLUMNS.map((column) => {
                const active = sortKey === column.key;
                return (
                  <th
                    key={column.key}
                    scope="col"
                    className={column.numeric ? "num" : undefined}
                    aria-sort={active ? (sortDir === "asc" ? "ascending" : "descending") : "none"}
                  >
                    <button
                      type="button"
                      className={`sort-button${active ? " is-active" : ""}`}
                      onClick={() => toggleSort(column.key)}
                      title={`Order by ${column.label}`}
                    >
                      {column.label}
                      <span className="sort-arrow" aria-hidden="true">
                        {active ? (sortDir === "asc" ? "↑" : "↓") : "↕"}
                      </span>
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const isOpen = expanded.has(row.id);
              const color = codecColor(row.id);
              return (
                <CodecTableRow
                  key={row.id}
                  row={row}
                  color={color}
                  open={isOpen}
                  onToggle={() => toggleExpanded(row.id)}
                />
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={SORT_COLUMNS.length + 1} className="empty-cell">
                  No codec matches these filters.
                  <button type="button" className="link-button" onClick={resetFilters}>
                    Reset search
                  </button>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <p className="table-footnote">
        <strong>Higher is better.</strong> Click any column header to reorder; click a row to see
        its per-resolution breakdown.{" "}
        <Formula>
          {
            "\\text{Codec Index}=100\\sqrt{\\frac{\\overline{\\mathrm{FPS}}}{\\max\\overline{\\mathrm{FPS}}}\\cdot\\frac{\\overline{Q}}{\\max\\overline{Q}}}"
          }
        </Formula>
        . Bitrate is reported for transparency and is not part of the score.
      </p>
    </div>
  );
}

interface CodecTableRowProps {
  row: CodecRow;
  color: string;
  open: boolean;
  onToggle: () => void;
}

function CodecTableRow({ row, color, open, onToggle }: CodecTableRowProps) {
  return (
    <>
      <tr className={`index-row${open ? " is-open" : ""}`}>
        <td className="col-expand">
          <button
            type="button"
            className="expand-button"
            aria-expanded={open}
            aria-controls={`details-${row.id}`}
            onClick={onToggle}
            title={open ? "Hide per-resolution results" : "Show per-resolution results"}
          >
            <span aria-hidden="true">{open ? "▾" : "▸"}</span>
            <span className="sr-only">Toggle details for {row.shortName}</span>
          </button>
        </td>
        <td className="num">
          <span className={`rank-pill rank-${row.rank}`}>#{row.rank}</span>
        </td>
        <td>
          <div className="codec-cell">
            <span className="codec-dot" style={{ background: color }} aria-hidden="true" />
            <div>
              <strong>{row.shortName}</strong>
              <span className="codec-full-name">{row.name}</span>
            </div>
          </div>
        </td>
        <td>
          <span className="backend-cell">{row.backend}</span>
        </td>
        <td className="num mono">{fmt(row.avgFps, 1)}</td>
        <td className="num mono">{fmt(row.avgQuality, 2)}</td>
        <td className="num index-score-cell">
          <div className="index-score">
            <span className="mono index-score-number">{fmt(row.codecIndex, 2)}</span>
            <span className="score-bar" aria-hidden="true">
              <span
                className="score-bar-fill"
                style={{ width: `${Math.min(100, row.codecIndex)}%`, background: color }}
              />
            </span>
          </div>
        </td>
        <td className="num mono">{fmt(row.avgPsnrYuv, 2)}</td>
        <td className="num mono">{fmt(row.avgSsimY, 4)}</td>
        <td className="num mono">{fmt(row.avgBitrateMbps, 2)}</td>
      </tr>
      {open && (
        <tr className="details-row" id={`details-${row.id}`}>
          <td colSpan={SORT_COLUMNS.length + 1}>
            <div className="details-panel">
              <p className="details-note">{row.notes}</p>
              <div className="table-scroll">
                <table className="details-table">
                  <thead>
                    <tr>
                      <th scope="col">Resolution</th>
                      <th scope="col" className="num">
                        Encode FPS
                      </th>
                      <th scope="col" className="num">
                        Decode FPS
                      </th>
                      <th scope="col" className="num">
                        Bitrate (Mbps)
                      </th>
                      <th scope="col" className="num">
                        PSNR-YUV
                      </th>
                      <th scope="col" className="num">
                        SSIM-Y
                      </th>
                      <th scope="col" className="num">
                        Quality
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {results.meta.resolutions.map((resolution) => {
                      const entry = row.perResolution[resolution.name];
                      if (!entry) return null;
                      return (
                        <tr key={resolution.name}>
                          <th scope="row">
                            {resolution.name}{" "}
                            <span className="muted">
                              {resolution.width}×{resolution.height} · {resolution.frames}f
                            </span>
                          </th>
                          <td className="num mono">{fmt(entry.encodeFps, 1)}</td>
                          <td className="num mono">{fmt(entry.decodeFps, 1)}</td>
                          <td className="num mono">{fmt(entry.bitrateMbps, 2)}</td>
                          <td className="num mono">{fmt(entry.psnrYuv, 2)}</td>
                          <td className="num mono">{fmt(entry.ssimY, 4)}</td>
                          <td className="num mono">{fmt(entry.quality, 2)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
