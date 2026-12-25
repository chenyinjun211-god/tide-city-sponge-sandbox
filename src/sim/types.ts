export type ScenarioMode = 'live' | 'replay';

export interface SimParams {
  /** 降雨强度 0-100 */
  rain: number;
  /** 不透水地表比例 0-100 */
  impervious: number;
  /** 绿色屋顶比例 0-100 */
  greenRoof: number;
  /** 透水铺装比例 0-100 */
  permeable: number;
  /** 调蓄池数量 0-6 */
  tanks: number;
}

export interface Metrics {
  t: number;
  rainRate: number;
  runoff: number;
  riverLevel: number;
  floodedArea: number;
  maxDepth: number;
  efficiency: number;
  energy: number;
  tankStored: number;
  tankCapacity: number;
  infiltration: number;
  peakRunoff: number;
}

export type EventLevel = 'info' | 'warn' | 'danger' | 'good';

export interface SimEvent {
  id: number;
  t: number;
  type: string;
  level: EventLevel;
  message: string;
  value?: number;
}

export interface FrameSnapshot {
  t: number;
  depth: Uint16Array;
  riverLevel: number;
  tankVolume: Float32Array;
  trafficClock: number;
  metrics: Metrics;
}

export interface ExportBundle {
  app: string;
  version: string;
  seed: number;
  exportedAt: string;
  params: SimParams;
  metrics: Metrics[];
  events: SimEvent[];
}
