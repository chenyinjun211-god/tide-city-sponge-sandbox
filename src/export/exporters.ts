import { SimulationEngine } from '../sim/engine';
import { metricsToCsv } from '../sim/history';
import { SimParams } from '../sim/types';

function timestamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export function downloadText(filename: string, text: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob(['﻿', text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportParamsJson(params: SimParams, seed: number): void {
  const payload = {
    app: '潮汐城市：可回溯的海绵城市沙盘',
    version: '1.0.0',
    seed,
    exportedAt: new Date().toISOString(),
    params,
    notes: '相同种子、参数和操作序列可复现关键模拟结果。'
  };
  downloadText(`潮汐城市-场景参数-${timestamp()}.json`, JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
}

export function exportMetricsCsv(engine: SimulationEngine): void {
  downloadText(`潮汐城市-指标序列-${timestamp()}.csv`, metricsToCsv(engine.metricLog), 'text/csv;charset=utf-8');
}

export function exportEventsJsonl(engine: SimulationEngine): void {
  const lines = engine.events.map((e) => JSON.stringify({
    time_min: Number(e.t.toFixed(2)),
    type: e.type,
    level: e.level,
    message: e.message,
    value: e.value === undefined ? null : Number(e.value.toFixed(4))
  }));
  downloadText(`潮汐城市-事件记录-${timestamp()}.jsonl`, lines.join('\n'), 'application/x-ndjson;charset=utf-8');
}
