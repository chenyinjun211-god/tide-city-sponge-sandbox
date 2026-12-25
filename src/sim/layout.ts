import { mulberry32 } from '../rng';

export const GRID_N = 48;
export const WORLD_SIZE = 160;
export const CELL_SIZE = WORLD_SIZE / GRID_N;
export const ROAD_LINES = [-60, -40, -20, 0, 20, 40, 60];
export const RIVER_HALF_WIDTH = 4.4;

export enum SurfaceKind {
  Water = 0,
  Road = 1,
  Building = 2,
  Green = 3,
  Parking = 4,
  Plaza = 5
}

export type BuildingType = 0 | 1 | 2;

export interface BuildingLayout {
  id: number;
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
  type: BuildingType;
  roofType: number;
  greenRank: number;
  hue: number;
  saturation: number;
  lightness: number;
}

export interface TankSite {
  id: number;
  x: number;
  z: number;
  rotation: number;
}

export interface LowPoint {
  x: number;
  z: number;
  depth: number;
  radius: number;
}

export interface CityLayout {
  seed: number;
  n: number;
  cell: number;
  elev: Float32Array;
  kind: Uint8Array;
  impervBase: Float32Array;
  permEligible: Float32Array;
  drainBase: Float32Array;
  buildingId: Int16Array;
  blockId: Uint8Array;
  road: Uint8Array;
  bridge: Uint8Array;
  tankId: Int8Array;
  buildings: BuildingLayout[];
  tanks: TankSite[];
  lowPoints: LowPoint[];
}

export function riverCenterZ(x: number): number {
  return 7 * Math.sin(x * 0.035) + 3.2 * Math.sin(x * 0.083 + 1.7);
}

export function gridIndex(ix: number, iz: number): number {
  return iz * GRID_N + ix;
}

export function worldToGrid(x: number, z: number): { ix: number; iz: number } {
  return {
    ix: Math.floor((x + WORLD_SIZE / 2) / CELL_SIZE),
    iz: Math.floor((z + WORLD_SIZE / 2) / CELL_SIZE)
  };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function nearestRoadDistance(v: number): number {
  let min = Infinity;
  for (const line of ROAD_LINES) min = Math.min(min, Math.abs(v - line));
  return min;
}

export function generateLayout(seed = 20261222): CityLayout {
  const n = GRID_N;
  const cell = CELL_SIZE;
  const count = n * n;
  const elev = new Float32Array(count);
  const kind = new Uint8Array(count);
  const impervBase = new Float32Array(count);
  const permEligible = new Float32Array(count);
  const drainBase = new Float32Array(count);
  const buildingId = new Int16Array(count).fill(-1);
  const blockId = new Uint8Array(count);
  const road = new Uint8Array(count);
  const bridge = new Uint8Array(count);
  const tankId = new Int8Array(count).fill(-1);

  const lowPoints: LowPoint[] = [
    { x: -40, z: -40, depth: 0.44, radius: 11.5 },
    { x: 40, z: -20, depth: 0.36, radius: 10.5 },
    { x: -20, z: 40, depth: 0.40, radius: 11.0 },
    { x: 42, z: 42, depth: 0.31, radius: 10.0 },
    { x: -58, z: 18, depth: 0.26, radius: 9.5 }
  ];

  const tanks: TankSite[] = [-60, -36, -12, 12, 36, 60].map((x, id) => {
    const side = id % 2 === 0 ? 1 : -1;
    return {
      id,
      x,
      z: riverCenterZ(x) + side * 9.2,
      rotation: side > 0 ? 0 : Math.PI
    };
  });

  interface BlockRect {
    x: number;
    z: number;
    w: number;
    d: number;
    buildingId: number;
  }
  const rects: BlockRect[] = [];
  const buildings: BuildingLayout[] = [];

  for (let bz = 0; bz < 8; bz++) {
    for (let bx = 0; bx < 8; bx++) {
      const cx = -70 + bx * 20;
      const cz = -70 + bz * 20;
      const rng = mulberry32(seed + bx * 92821 + bz * 68917);
      const roll = rng();
      // 约 18% 绿地、14% 停车场，其余为三类建筑街区。
      const blockType = roll < 0.18 ? 3 : roll < 0.32 ? 4 : roll < 0.60 ? 0 : roll < 0.82 ? 1 : 2;

      if (blockType === 0) {
        for (const ox of [-3.5, 3.5]) {
          for (const oz of [-3.5, 3.5]) {
            const id = buildings.length;
            buildings.push({
              id,
              x: cx + ox + (rng() - 0.5) * 0.8,
              z: cz + oz + (rng() - 0.5) * 0.8,
              w: 4.8 + rng() * 1.2,
              d: 4.8 + rng() * 1.2,
              h: 8 + rng() * 14,
              type: 0,
              roofType: rng() < 0.55 ? 1 : 0,
              greenRank: rng(),
              hue: 0.08 + rng() * 0.06,
              saturation: 0.18 + rng() * 0.12,
              lightness: 0.62 + rng() * 0.12
            });
            rects.push({ x: buildings[id].x, z: buildings[id].z, w: buildings[id].w, d: buildings[id].d, buildingId: id });
          }
        }
      } else if (blockType === 1) {
        const pieces = rng() < 0.55 ? 2 : 1;
        for (let p = 0; p < pieces; p++) {
          const ox = pieces === 2 ? (p === 0 ? -3.4 : 3.4) : 0;
          const id = buildings.length;
          const w = pieces === 2 ? 5.8 + rng() * 1.2 : 9.5 + rng() * 2.0;
          const d = 7.0 + rng() * 2.0;
          buildings.push({
            id,
            x: cx + ox,
            z: cz + (rng() - 0.5) * 1.2,
            w,
            d,
            h: 14 + rng() * 18,
            type: 1,
            roofType: 0,
            greenRank: rng(),
            hue: 0.56 + rng() * 0.08,
            saturation: 0.10 + rng() * 0.10,
            lightness: 0.58 + rng() * 0.14
          });
          rects.push({ x: buildings[id].x, z: buildings[id].z, w, d, buildingId: id });
        }
      } else if (blockType === 2) {
        const id = buildings.length;
        const w = 7.5 + rng() * 2.2;
        const d = 7.5 + rng() * 2.2;
        buildings.push({
          id,
          x: cx + (rng() - 0.5) * 1.0,
          z: cz + (rng() - 0.5) * 1.0,
          w,
          d,
          h: 30 + rng() * 30,
          type: 2,
          roofType: 0,
          greenRank: rng(),
          hue: 0.58 + rng() * 0.06,
          saturation: 0.08 + rng() * 0.08,
          lightness: 0.50 + rng() * 0.16
        });
        rects.push({ x: buildings[id].x, z: buildings[id].z, w, d, buildingId: id });
      }
    }
  }

  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const i = gridIndex(ix, iz);
      const x = -WORLD_SIZE / 2 + (ix + 0.5) * cell;
      const z = -WORLD_SIZE / 2 + (iz + 0.5) * cell;
      const rz = riverCenterZ(x);
      const riverDist = Math.abs(z - rz);
      const dxRoad = nearestRoadDistance(x);
      const dzRoad = nearestRoadDistance(z);
      const nearRoad = Math.min(dxRoad, dzRoad) < 3.15;
      const nearBridge = nearRoad && riverDist < 5.4;
      const bX = Math.max(0, Math.min(7, Math.floor((x + 80) / 20)));
      const bZ = Math.max(0, Math.min(7, Math.floor((z + 80) / 20)));
      blockId[i] = bZ * 8 + bX;

      let e: number;
      let surface: SurfaceKind;

      if (riverDist < RIVER_HALF_WIDTH && !nearBridge) {
        e = -1.35 + 0.08 * Math.sin(x * 0.18);
        surface = SurfaceKind.Water;
      } else {
        const bank = smoothstep(RIVER_HALF_WIDTH, RIVER_HALF_WIDTH + 4.2, riverDist);
        e = -1.25 + bank * (1.55 + Math.min(Math.max(riverDist - 8, 0), 60) * 0.010);
        e += 0.10 * Math.sin(x * 0.071 + z * 0.023) + 0.07 * Math.sin(z * 0.097 - x * 0.031);

        for (const low of lowPoints) {
          const d2 = (x - low.x) ** 2 + (z - low.z) ** 2;
          e -= low.depth * Math.exp(-d2 / (low.radius * low.radius));
        }

        if (nearBridge) {
          e = 1.12 + 0.03 * Math.sin(x * 0.4);
          surface = SurfaceKind.Road;
          bridge[i] = 1;
          road[i] = 1;
        } else if (nearRoad) {
          e = Math.max(e, 0.24);
          surface = SurfaceKind.Road;
          road[i] = 1;
        } else {
          e = Math.max(e, 0.30);
          const blockRoll = mulberry32(seed + blockId[i] * 4099)();
          surface = blockRoll < 0.18 ? SurfaceKind.Green : blockRoll < 0.32 ? SurfaceKind.Parking : SurfaceKind.Plaza;

          for (const r of rects) {
            if (Math.abs(x - r.x) <= r.w / 2 && Math.abs(z - r.z) <= r.d / 2) {
              surface = SurfaceKind.Building;
              buildingId[i] = r.buildingId;
              break;
            }
          }

          if (surface === SurfaceKind.Plaza) {
            const patch = Math.sin(x * 0.31) * Math.cos(z * 0.27) + Math.sin((x + z) * 0.13);
            if (patch > 1.05) surface = SurfaceKind.Green;
          }
        }
      }

      // 调蓄池站点覆盖为硬质池前广场。
      for (const tank of tanks) {
        if (Math.abs(x - tank.x) < 4.6 && Math.abs(z - tank.z) < 3.4 && !bridge[i] && surface !== SurfaceKind.Water) {
          surface = SurfaceKind.Plaza;
          tankId[i] = tank.id;
          e = Math.max(0.34, e * 0.6 + 0.34 * 0.4);
        }
      }

      elev[i] = e;
      kind[i] = surface;

      switch (surface) {
        case SurfaceKind.Road:
          impervBase[i] = 0.90;
          permEligible[i] = bridge[i] ? 0.05 : 0.34;
          drainBase[i] = bridge[i] ? 0.0042 : 0.0030;
          break;
        case SurfaceKind.Building:
          impervBase[i] = 0.92;
          permEligible[i] = 0;
          drainBase[i] = 0.00055;
          break;
        case SurfaceKind.Parking:
          impervBase[i] = 0.95;
          permEligible[i] = 0.82;
          drainBase[i] = 0.0017;
          break;
        case SurfaceKind.Plaza:
          impervBase[i] = 0.70;
          permEligible[i] = 0.62;
          drainBase[i] = 0.0011;
          break;
        case SurfaceKind.Green:
          impervBase[i] = 0.12;
          permEligible[i] = 0;
          drainBase[i] = 0.0004;
          break;
        default:
          impervBase[i] = 0;
          permEligible[i] = 0;
          drainBase[i] = 0;
      }
    }
  }

  return {
    seed,
    n,
    cell,
    elev,
    kind,
    impervBase,
    permEligible,
    drainBase,
    buildingId,
    blockId,
    road,
    bridge,
    tankId,
    buildings,
    tanks,
    lowPoints
  };
}
