import { SimulationEngine } from './engine';
import { FrameSnapshot, Metrics } from './types';

const MAX_FRAMES = 360;

export class TimelineHistory {
  readonly frames: FrameSnapshot[] = [];

  clear(): void {
    this.frames.length = 0;
  }

  push(engine: SimulationEngine): FrameSnapshot {
    const frame: FrameSnapshot = {
      t: engine.time,
      depth: engine.createDepthSnapshot(),
      riverLevel: engine.riverLevel,
      tankVolume: new Float32Array(engine.tankVolume),
      trafficClock: engine.trafficClock,
      metrics: { ...engine.metrics }
    };
    this.frames.push(frame);
    if (this.frames.length > MAX_FRAMES) this.frames.shift();
    return frame;
  }

  nearestIndex(time: number): number {
    if (this.frames.length === 0) return -1;
    let best = 0;
    let bestDistance = Infinity;
    for (let i = 0; i < this.frames.length; i++) {
      const d = Math.abs(this.frames[i].t - time);
      if (d < bestDistance) {
        bestDistance = d;
        best = i;
      }
    }
    return best;
  }

  duration(): number {
    if (this.frames.length < 2) return 0;
    return this.frames[this.frames.length - 1].t - this.frames[0].t;
  }

  start(): number {
    return this.frames[0]?.t ?? 0;
  }

  end(): number {
    return this.frames[this.frames.length - 1]?.t ?? 0;
  }
}

export function metricsToCsv(metrics: Metrics[]): string {
  const header = [
    'time_min',
    'rain_mmh',
    'runoff_m3_min',
    'river_level_m',
    'flooded_area_m2',
    'max_depth_m',
    'traffic_efficiency',
    'energy_index',
    'tank_stored_m3',
    'tank_capacity_m3',
    'infiltration_m3_min',
    'peak_runoff_m3_min'
  ];
  const rows = metrics.map((m) => [
    m.t.toFixed(2),
    m.rainRate.toFixed(2),
    m.runoff.toFixed(3),
    m.riverLevel.toFixed(3),
    m.floodedArea.toFixed(1),
    m.maxDepth.toFixed(3),
    m.efficiency.toFixed(4),
    m.energy.toFixed(1),
    m.tankStored.toFixed(1),
    m.tankCapacity.toFixed(1),
    m.infiltration.toFixed(3),
    m.peakRunoff.toFixed(3)
  ]);
  return [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
}
