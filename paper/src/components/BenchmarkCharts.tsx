import { useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from "recharts";
import benchmarkResults from "../data/benchmark-results.ts";
import { codecColor, type BenchmarkResults } from "../lib/benchmark-types.ts";

const results = benchmarkResults as BenchmarkResults;

type Metric = "encodeFps" | "bitrateMbps";

interface BarDatum {
  id: string;
  name: string;
  value: number;
  decodeFps: number;
  quality: number;
}

interface ScatterDatum {
  id: string;
  name: string;
  avgFps: number;
  avgQuality: number;
  codecIndex: number;
  avgBitrateMbps: number;
  avgPsnrYuv: number;
  avgSsimY: number;
}

const numberFormat = (value: number, digits: number): string =>
  value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });

function ScatterTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: { payload?: ScatterDatum }[];
}) {
  const point = payload?.[0]?.payload;
  if (!active || !point) return null;
  return (
    <div className="chart-tooltip">
      <strong>{point.name}</strong>
      <span>AVG FPS: {numberFormat(point.avgFps, 1)}</span>
      <span>AVG Quality: {numberFormat(point.avgQuality, 2)}</span>
      <span>Codec Index: {numberFormat(point.codecIndex, 2)}</span>
      <span>Bitrate: {numberFormat(point.avgBitrateMbps, 2)} Mbps</span>
    </div>
  );
}

/** Recharts panel: throughput/bitrate bars by resolution plus the speed–quality map. */
export function BenchmarkCharts() {
  const resolutions = results.meta.resolutions;
  const [resolution, setResolution] = useState("1080p");
  const [metric, setMetric] = useState<Metric>("encodeFps");

  const barData = useMemo<BarDatum[]>(() => {
    const rows = results.rows
      .map((row) => {
        const entry = row.perResolution[resolution];
        return {
          id: row.id,
          name: row.shortName,
          value: entry ? entry[metric] : 0,
          decodeFps: entry ? entry.decodeFps : 0,
          quality: entry ? entry.quality : 0,
        };
      })
      .sort((a, b) => b.value - a.value);
    return rows;
  }, [resolution, metric]);

  const scatterData = useMemo<ScatterDatum[]>(
    () =>
      results.rows.map((row) => ({
        id: row.id,
        name: row.shortName,
        avgFps: row.avgFps,
        avgQuality: row.avgQuality,
        codecIndex: row.codecIndex,
        avgBitrateMbps: row.avgBitrateMbps,
        avgPsnrYuv: row.avgPsnrYuv,
        avgSsimY: row.avgSsimY,
      })),
    [],
  );

  const isFps = metric === "encodeFps";
  const unit = isFps ? "fps" : "Mbps";
  const metricLabel = isFps ? "Encode throughput" : "Bitrate";
  const resolutionInfo = resolutions.find((r) => r.name === resolution);
  const fpsValues = results.rows.map((row) => row.avgFps).filter((value) => value > 0);
  const xDomainMin = Math.max(1, Math.floor(Math.min(...fpsValues) * 0.8));
  const xDomainMax = Math.max(10, Math.ceil((Math.max(...fpsValues) * 1.2) / 10) * 10);
  const xTicks = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000].filter(
    (tick) => tick >= xDomainMin && tick <= xDomainMax,
  );
  const qualityMin = Math.max(
    0,
    Math.floor(Math.min(...results.rows.map((row) => row.avgQuality)) / 10) * 10,
  );
  const qualityTicks = Array.from(
    { length: 7 },
    (_, index) => qualityMin + ((100 - qualityMin) / 6) * index,
  );

  return (
    <div className="charts-grid">
      <article className="chart-card chart-card--wide">
        <div className="chart-header">
          <div>
            <h3>{metricLabel} by resolution</h3>
            <p>
              {resolutionInfo
                ? `${resolutionInfo.width}×${resolutionInfo.height} · ${resolutionInfo.frames} frames · ${results.meta.fps} fps source`
                : resolution}
            </p>
          </div>
          <div className="chart-controls">
            <fieldset className="segmented" aria-label="Benchmark resolution">
              <legend className="sr-only">Benchmark resolution</legend>
              {resolutions.map((r) => (
                <button
                  key={r.name}
                  type="button"
                  className={r.name === resolution ? "is-active" : ""}
                  aria-pressed={r.name === resolution}
                  onClick={() => setResolution(r.name)}
                >
                  {r.name}
                </button>
              ))}
            </fieldset>
            <fieldset className="segmented" aria-label="Metric">
              <legend className="sr-only">Metric</legend>
              <button
                type="button"
                className={isFps ? "is-active" : ""}
                aria-pressed={isFps}
                onClick={() => setMetric("encodeFps")}
              >
                FPS
              </button>
              <button
                type="button"
                className={!isFps ? "is-active" : ""}
                aria-pressed={!isFps}
                onClick={() => setMetric("bitrateMbps")}
              >
                Bitrate
              </button>
            </fieldset>
          </div>
        </div>
        <div className="chart-body">
          <ResponsiveContainer width="100%" height={310}>
            <BarChart
              data={barData}
              layout="vertical"
              margin={{ top: 6, right: 34, bottom: 6, left: 8 }}
            >
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" horizontal={false} />
              <XAxis
                type="number"
                tickFormatter={(value: number) => numberFormat(value, isFps ? 0 : 1)}
                tick={{ fill: "var(--muted)", fontSize: 12 }}
                axisLine={{ stroke: "var(--border)" }}
                tickLine={false}
                label={{
                  value: unit,
                  position: "insideBottomRight",
                  offset: -2,
                  fill: "var(--muted)",
                  fontSize: 12,
                }}
              />
              <YAxis
                type="category"
                dataKey="name"
                width={116}
                tick={{ fill: "var(--fg)", fontSize: 13, fontWeight: 600 }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                cursor={{ fill: "var(--surface-2)" }}
                contentStyle={{
                  background: "var(--surface)",
                  border: "1px solid var(--border)",
                  borderRadius: 10,
                  color: "var(--fg)",
                  boxShadow: "var(--shadow-sm)",
                }}
                formatter={(value) => [
                  `${numberFormat(Number(value), isFps ? 1 : 2)} ${unit}`,
                  isFps ? "Encode FPS" : "Bitrate",
                ]}
              />
              <Bar dataKey="value" radius={[0, 7, 7, 0]} isAnimationActive animationDuration={500}>
                {barData.map((entry) => (
                  <Cell key={entry.id} fill={codecColor(entry.id)} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      </article>

      <article className="chart-card chart-card--wide">
        <div className="chart-header">
          <div>
            <h3>AVG FPS vs AVG Quality</h3>
            <p>
              Geometric-mean throughput across all four resolutions versus mean composite quality.
              Bubble area encodes Codec Index.
            </p>
          </div>
        </div>
        <div className="chart-body">
          <ResponsiveContainer width="100%" height={360}>
            <ScatterChart margin={{ top: 26, right: 36, bottom: 26, left: 6 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
              <XAxis
                type="number"
                dataKey="avgFps"
                name="AVG FPS"
                scale="log"
                domain={[xDomainMin, xDomainMax]}
                ticks={xTicks}
                tickFormatter={(value: number) => `${value}`}
                tick={{ fill: "var(--muted)", fontSize: 12 }}
                axisLine={{ stroke: "var(--border)" }}
                tickLine={false}
                label={{
                  value: "AVG FPS (log scale)",
                  position: "insideBottom",
                  offset: -14,
                  fill: "var(--muted)",
                  fontSize: 12,
                }}
              />
              <YAxis
                type="number"
                dataKey="avgQuality"
                name="AVG Quality"
                domain={[qualityMin, 100]}
                ticks={qualityTicks}
                tick={{ fill: "var(--muted)", fontSize: 12 }}
                axisLine={{ stroke: "var(--border)" }}
                tickLine={false}
                label={{
                  value: "AVG Quality (0–100)",
                  angle: -90,
                  position: "insideLeft",
                  fill: "var(--muted)",
                  fontSize: 12,
                }}
              />
              <ZAxis type="number" dataKey="codecIndex" range={[140, 520]} />
              <Tooltip
                cursor={{ strokeDasharray: "3 3", stroke: "var(--border-strong)" }}
                content={<ScatterTooltip />}
              />
              <Scatter name="Codecs" data={scatterData} isAnimationActive animationDuration={500}>
                {scatterData.map((point) => (
                  <Cell key={point.id} fill={codecColor(point.id)} fillOpacity={0.82} />
                ))}
                <LabelList
                  dataKey="name"
                  position="top"
                  offset={12}
                  style={{ fill: "var(--fg)", fontSize: 12, fontWeight: 600 }}
                />
              </Scatter>
            </ScatterChart>
          </ResponsiveContainer>
        </div>
      </article>
      <p className="chart-footnote">
        Bars and bubbles use one colour per codec across every chart. Times are single-run wall
        clock measurements on the host listed in Section 6 and include encoder/decoder
        initialization.
      </p>
    </div>
  );
}
