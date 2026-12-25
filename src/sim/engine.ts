import {
  CELL_SIZE,
  CityLayout,
  RIVER_HALF_WIDTH,
  SurfaceKind,
  generateLayout,
  riverCenterZ
} from './layout';
import { Metrics, SimEvent, SimParams } from './types';

const FIXED_DT_MIN = 0.25;
const RAIN_M_PER_MIN_AT_100 = 0.09 / 60;
const TANK_CAPACITY_M3 = 85;
const RIVER_AREA_M2 = 620;
const RIVER_BED_M = -1.35;
const INITIAL_RIVER_LEVEL_M = -0.72;
const DEPTH_LIMIT_M = 6;

export const TANK_CAPACITY = TANK_CAPACITY_M3;

export function baselineParams(params: SimParams): SimParams {
  return {
    ...params,
    greenRoof: 0,
    permeable: 0,
    tanks: 0
  };
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export class SimulationEngine {
  readonly seed: number;
  readonly layout: CityLayout;
  params: SimParams;

  time = 0;
  depth: Float32Array;
  roofStore: Float32Array;
  tankVolume: Float32Array;
  riverLevel = INITIAL_RIVER_LEVEL_M;
  riverVolume = 0;
  trafficClock = 0;
  peakRunoff = 0;
  infiltrationTotal = 0;

  imperv: Float32Array;
  greenFrac: Float32Array;
  permFrac: Float32Array;
  drainCapacity: Float32Array;
  private flowDelta: Float32Array;

  metrics: Metrics;
  metricLog: Metrics[] = [];
  events: SimEvent[] = [];
  private eventId = 1;
  private flags = {
    rain: false,
    pondWarn: false,
    pondDanger: false,
    trafficWarn: false,
    riverWarn: false,
    tankFull: false
  };

  constructor(seed = 20261222, params?: SimParams) {
    this.seed = seed;
    this.layout = generateLayout(seed);
    this.params = params ?? {
      rain: 72,
      impervious: 68,
      greenRoof: 18,
      permeable: 12,
      tanks: 1
    };
    const count = this.layout.n * this.layout.n;
    this.depth = new Float32Array(count);
    this.roofStore = new Float32Array(count);
    this.tankVolume = new Float32Array(6);
    this.imperv = new Float32Array(count);
    this.greenFrac = new Float32Array(count);
    this.permFrac = new Float32Array(count);
    this.drainCapacity = new Float32Array(count);
    this.flowDelta = new Float32Array(count);
    this.riverVolume = (this.riverLevel - RIVER_BED_M) * RIVER_AREA_M2;
    this.metrics = this.computeMetrics(0, 0, 0, 0);
    this.recomputeSurface();
  }

  reset(params?: SimParams): void {
    if (params) this.params = { ...params };
    this.time = 0;
    this.depth.fill(0);
    this.roofStore.fill(0);
    this.tankVolume.fill(0);
    this.riverLevel = INITIAL_RIVER_LEVEL_M;
    this.riverVolume = (this.riverLevel - RIVER_BED_M) * RIVER_AREA_M2;
    this.trafficClock = 0;
    this.peakRunoff = 0;
    this.infiltrationTotal = 0;
    this.metricLog = [];
    this.events = [];
    this.eventId = 1;
    this.flags = {
      rain: false,
      pondWarn: false,
      pondDanger: false,
      trafficWarn: false,
      riverWarn: false,
      tankFull: false
    };
    this.recomputeSurface();
    this.metrics = this.computeMetrics(0, 0, 0, 0);
  }

  setParams(params: SimParams): void {
    const rainChanged = params.rain !== this.params.rain;
    this.params = { ...params };
    this.recomputeSurface();
    if (rainChanged && this.time > 0.5) {
      if (params.rain >= 45 && !this.flags.rain) {
        this.emit('rain_start', 'info', `降雨增强至 ${Math.round(params.rain)}%，地表径流开始汇集`, params.rain);
        this.flags.rain = true;
      } else if (params.rain < 25) {
        this.flags.rain = false;
      }
    }
  }

  recomputeSurface(): void {
    const { kind, buildingId, permEligible, drainBase, buildings } = this.layout;
    const imperviousTarget = this.params.impervious / 100;
    const permTarget = this.params.permeable / 100;
    const greenTarget = this.params.greenRoof / 100;

    for (let i = 0; i < kind.length; i++) {
      const k = kind[i];
      this.permFrac[i] = permEligible[i] * permTarget;

      let green = 0;
      const bid = buildingId[i];
      if (bid >= 0) {
        const b = buildings[bid];
        if (b.roofType === 0 && b.greenRank <= greenTarget) green = 1;
      }
      this.greenFrac[i] = green;

      if (k === SurfaceKind.Water) {
        this.imperv[i] = 0;
      } else if (k === SurfaceKind.Green) {
        this.imperv[i] = clamp((0.08 + 0.34 * imperviousTarget) * (1 - this.permFrac[i] * 0.35), 0.03, 0.42);
      } else {
        const base = 0.42 + 0.56 * imperviousTarget;
        this.imperv[i] = clamp(base * (1 - this.permFrac[i] * 0.48), 0.08, 0.97);
      }

      const backwater = this.riverLevel > -0.28
        ? clamp(1 - (this.riverLevel + 0.28) / 0.85, 0.22, 1)
        : 1;
      this.drainCapacity[i] = drainBase[i] * (0.72 + 0.28 * imperviousTarget) * backwater;
    }
  }

  step(dt = FIXED_DT_MIN): Metrics {
    this.time += dt;
    const n = this.layout.n;
    const cellArea = CELL_SIZE * CELL_SIZE;
    const rainDepth = (this.params.rain / 100) * RAIN_M_PER_MIN_AT_100 * dt;

    let pipeVolume = 0;
    let infiltratedVolume = 0;
    let directRunoffVolume = 0;
    let surfaceToRiver = 0;

    const activeTanks = Math.round(this.params.tanks);
    let tankFreeCapacity = 0;
    for (let t = 0; t < activeTanks; t++) {
      tankFreeCapacity += Math.max(0, TANK_CAPACITY_M3 - this.tankVolume[t]);
    }
    const tankTotalCapacity = Math.max(1, activeTanks * TANK_CAPACITY_M3);
    const networkStorageFactor = activeTanks > 0
      ? 0.7 + 2.4 * clamp(tankFreeCapacity / tankTotalCapacity, 0, 1)
      : 1;
    const drainageBackwater = this.riverLevel > -0.28
      ? clamp(1 - (this.riverLevel + 0.28) / 0.85, 0.28, 1)
      : 1;

    // 1. 降雨、绿色屋顶滞蓄、下渗与雨水口排水。
    for (let iz = 0; iz < n; iz++) {
      for (let ix = 0; ix < n; ix++) {
        const i = iz * n + ix;
        if (this.layout.kind[i] === SurfaceKind.Water) continue;

        let incoming = rainDepth;

        if (this.greenFrac[i] > 0) {
          const greenCapacity = 0.045 * this.greenFrac[i];
          const free = Math.max(0, greenCapacity - this.roofStore[i]);
          const captured = Math.min(incoming * this.greenFrac[i], free);
          this.roofStore[i] += captured;
          incoming -= captured;
          const delayedRelease = Math.min(this.roofStore[i], dt * 0.00035);
          this.roofStore[i] -= delayedRelease;
          incoming += delayedRelease;
        }

        this.depth[i] += incoming;

        let infiltrationRate = 0.000035;
        if (this.layout.kind[i] === SurfaceKind.Green) infiltrationRate = 0.00135;
        infiltrationRate = Math.max(infiltrationRate, this.permFrac[i] * 0.0018);
        const infiltrationDepth = Math.min(this.depth[i], infiltrationRate * dt);
        this.depth[i] -= infiltrationDepth;
        infiltratedVolume += infiltrationDepth * cellArea;

        let drainRate = 0.00006;
        if (this.layout.road[i]) drainRate = this.layout.bridge[i] ? 0.0026 : 0.0016;
        else if (this.layout.kind[i] === SurfaceKind.Parking) drainRate = 0.0010;
        else if (this.layout.kind[i] === SurfaceKind.Plaza) drainRate = 0.0007;
        else if (this.layout.kind[i] === SurfaceKind.Green) drainRate = 0.0004;

        const drainDepthCap = Math.min(
          this.depth[i],
          drainRate * dt * networkStorageFactor * drainageBackwater
        );
        this.depth[i] -= drainDepthCap;
        pipeVolume += drainDepthCap * cellArea;

        directRunoffVolume += Math.max(0, incoming - infiltrationDepth) * cellArea * this.imperv[i];
      }
    }

    // 2. 简化地表汇流：按水位差在四邻域间确定性扩散。
    this.flowDelta.fill(0);
    const { elev, kind } = this.layout;

    const exchange = (a: number, b: number) => {
      const aWater = kind[a] === SurfaceKind.Water;
      const bWater = kind[b] === SurfaceKind.Water;

      if (aWater && bWater) return;

      if (aWater || bWater) {
        const land = aWater ? b : a;
        const waterIsA = aWater;
        const landWaterSurface = elev[land] + this.depth[land];
        const diff = landWaterSurface - this.riverLevel;
        if (diff > 0.012 && this.depth[land] > 0.004) {
          const qDepth = Math.min(this.depth[land] * 0.38, diff * 0.10);
          this.flowDelta[land] -= qDepth;
          surfaceToRiver += qDepth * cellArea;
        }
        return;
      }

      const wa = elev[a] + this.depth[a];
      const wb = elev[b] + this.depth[b];
      const diff = wa - wb;
      if (Math.abs(diff) < 0.0008) return;

      let q = diff * 0.072;
      if (q > 0) q = Math.min(q, this.depth[a] * 0.34);
      else q = Math.max(q, -this.depth[b] * 0.34);

      this.flowDelta[a] -= q;
      this.flowDelta[b] += q;
    };

    for (let iz = 0; iz < n; iz++) {
      for (let ix = 0; ix < n; ix++) {
        const i = iz * n + ix;
        if (ix + 1 < n) exchange(i, i + 1);
        if (iz + 1 < n) exchange(i, i + n);
      }
    }

    for (let i = 0; i < this.depth.length; i++) {
      if (kind[i] !== SurfaceKind.Water) {
        this.depth[i] = clamp(this.depth[i] + this.flowDelta[i], 0, DEPTH_LIMIT_M);
      }
    }

    // 3. 调蓄池削峰与受控释放。
    let riverInflow = pipeVolume + surfaceToRiver;
    let tankStored = 0;

    for (let t = 0; t < 6; t++) {
      if (t >= activeTanks) {
        this.tankVolume[t] = 0;
        continue;
      }
      const free = Math.max(0, TANK_CAPACITY_M3 - this.tankVolume[t]);
      const accepted = Math.min(riverInflow, free);
      this.tankVolume[t] += accepted;
      riverInflow -= accepted;

      const release = Math.min(this.tankVolume[t], dt * 0.52);
      this.tankVolume[t] -= release;
      riverInflow += release;
      tankStored += this.tankVolume[t];
    }

    // 4. 河道线性水库演进。
    this.riverVolume += riverInflow;
    const riverOutflow = this.riverVolume * (1 - Math.exp(-0.012 * dt));
    this.riverVolume = Math.max(0, this.riverVolume - riverOutflow);
    this.riverLevel = RIVER_BED_M + this.riverVolume / RIVER_AREA_M2;
    this.recomputeSurface();

    this.infiltrationTotal += infiltratedVolume;
    const runoffRate = directRunoffVolume / dt;
    this.peakRunoff = Math.max(this.peakRunoff, runoffRate);

    this.metrics = this.computeMetrics(runoffRate, riverInflow, infiltratedVolume / dt, tankStored);
    this.metricLog.push({ ...this.metrics });
    if (this.metricLog.length > 6000) this.metricLog.shift();
    this.checkEvents();
    return this.metrics;
  }

  private computeMetrics(
    runoffRate: number,
    _riverInflowRate: number,
    infiltrationRate: number,
    tankStored: number
  ): Metrics {
    const n = this.layout.n;
    const cellArea = CELL_SIZE * CELL_SIZE;
    let floodedArea = 0;
    let maxDepth = 0;
    let efficiencySum = 0;
    let roadCount = 0;

    for (let i = 0; i < n * n; i++) {
      if (this.layout.kind[i] === SurfaceKind.Water) continue;
      const d = this.depth[i];
      if (d > 0.05) floodedArea += cellArea;
      if (this.layout.road[i]) {
        maxDepth = Math.max(maxDepth, d);
        roadCount++;
        let speed = 1;
        if (d > 0.015) {
          speed = 1 / (1 + (d / 0.05) ** 2);
        }
        efficiencySum += speed;
      } else {
        maxDepth = Math.max(maxDepth, d);
      }
    }

    const efficiency = roadCount > 0 ? efficiencySum / roadCount : 1;
    this.trafficClock += FIXED_DT_MIN * (0.08 + 0.92 * efficiency);

    const drainagePumpLoad = this.metricLog.length > 0
      ? Math.max(0, runoffRate - infiltrationRate * cellArea * 0.2)
      : 0;
    const riverStress = clamp((this.riverLevel + 0.25) / 0.9, 0, 1.4);
    const energy = Math.round(
      96 +
      (1 - efficiency) * 72 +
      Math.min(18, drainagePumpLoad * 0.55) +
      riverStress * 10
    );

    const activeCapacity = Math.round(this.params.tanks) * TANK_CAPACITY_M3;

    return {
      t: this.time,
      rainRate: (this.params.rain / 100) * 90,
      runoff: runoffRate,
      riverLevel: this.riverLevel,
      floodedArea,
      maxDepth,
      efficiency,
      energy,
      tankStored,
      tankCapacity: activeCapacity,
      infiltration: infiltrationRate,
      peakRunoff: this.peakRunoff
    };
  }

  private emit(type: string, level: SimEvent['level'], message: string, value?: number): void {
    this.events.push({ id: this.eventId++, t: this.time, type, level, message, value });
    if (this.events.length > 800) this.events.shift();
  }

  private checkEvents(): void {
    const m = this.metrics;

    if (this.params.rain >= 45 && !this.flags.rain) {
      this.flags.rain = true;
      this.emit('rain_start', 'info', `降雨增强至 ${Math.round(this.params.rain)}%，地表径流正在形成`, this.params.rain);
    }
    if (this.params.rain < 25 && this.flags.rain) {
      this.flags.rain = false;
      this.emit('rain_stop', 'good', '降雨减弱，管网与河道逐步泄洪', this.params.rain);
    }

    if (m.maxDepth >= 0.16 && !this.flags.pondWarn) {
      this.flags.pondWarn = true;
      this.emit('pond_warn', 'warn', '低洼路口出现明显积水，车辆开始减速', m.maxDepth);
    }
    if (m.maxDepth >= 0.30 && !this.flags.pondDanger) {
      this.flags.pondDanger = true;
      this.emit('pond_danger', 'danger', '局部积水超过 30 厘米，道路通行接近中断', m.maxDepth);
    }
    if (m.maxDepth < 0.10 && this.flags.pondWarn) {
      this.flags.pondWarn = false;
      this.flags.pondDanger = false;
      this.emit('pond_recover', 'good', '积水消退，道路通行正在恢复', m.maxDepth);
    }

    if (m.efficiency < 0.72 && !this.flags.trafficWarn) {
      this.flags.trafficWarn = true;
      this.emit('traffic_slow', 'warn', '道路通行效率明显下降，拥堵推高能耗', m.efficiency);
    }
    if (m.efficiency > 0.86 && this.flags.trafficWarn) {
      this.flags.trafficWarn = false;
      this.emit('traffic_recover', 'good', '交通效率恢复，拥堵能耗下降', m.efficiency);
    }

    if (m.riverLevel > -0.12 && !this.flags.riverWarn) {
      this.flags.riverWarn = true;
      this.emit('river_warn', 'danger', '河流水位偏高，雨水口排水受到顶托', m.riverLevel);
    }
    if (m.riverLevel < -0.32 && this.flags.riverWarn) {
      this.flags.riverWarn = false;
      this.emit('river_recover', 'good', '河道水位回落，排水顶托缓解', m.riverLevel);
    }

    if (m.tankCapacity > 0 && m.tankStored / m.tankCapacity > 0.92 && !this.flags.tankFull) {
      this.flags.tankFull = true;
      this.emit('tank_full', 'warn', '调蓄池接近满负荷，洪峰仍需河道承泄', m.tankStored);
    }
    if (m.tankCapacity > 0 && m.tankStored / m.tankCapacity < 0.55 && this.flags.tankFull) {
      this.flags.tankFull = false;
    }
  }

  /** 生成压缩快照，深度以毫米保存。 */
  createDepthSnapshot(): Uint16Array {
    const snapshot = new Uint16Array(this.depth.length);
    for (let i = 0; i < this.depth.length; i++) {
      snapshot[i] = Math.round(clamp(this.depth[i], 0, DEPTH_LIMIT_M) * 1000);
    }
    return snapshot;
  }

  restoreDepthSnapshot(snapshot: Uint16Array): void {
    for (let i = 0; i < this.depth.length; i++) this.depth[i] = snapshot[i] / 1000;
  }

  /** 供点击查询和调试使用。 */
  cellAtWorld(x: number, z: number) {
    const ix = Math.floor((x + 80) / CELL_SIZE);
    const iz = Math.floor((z + 80) / CELL_SIZE);
    if (ix < 0 || iz < 0 || ix >= this.layout.n || iz >= this.layout.n) return null;
    const index = iz * this.layout.n + ix;
    return { ix, iz, index, riverZ: riverCenterZ(x) };
  }
}
