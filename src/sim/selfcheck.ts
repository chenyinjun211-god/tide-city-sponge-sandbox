import { fnv1aHash } from '../rng';
import { SimulationEngine } from './engine';
import { SimParams } from './types';

function runScriptedScenario(seed: number): { hash: string; finalTime: number; maxDepth: number } {
  const params: SimParams = {
    rain: 20,
    impervious: 62,
    greenRoof: 10,
    permeable: 8,
    tanks: 1
  };
  const engine = new SimulationEngine(seed, params);
  const sampled: number[] = [];

  const sample = () => {
    const m = engine.metrics;
    sampled.push(
      m.t,
      m.rainRate,
      m.runoff,
      m.riverLevel,
      m.floodedArea,
      m.maxDepth,
      m.efficiency,
      m.energy,
      m.tankStored
    );
  };

  for (let i = 0; i < 40; i++) {
    engine.step();
    if (i % 10 === 0) sample();
  }

  engine.setParams({ rain: 84, impervious: 78, greenRoof: 12, permeable: 6, tanks: 1 });
  for (let i = 0; i < 140; i++) {
    engine.step();
    if (i % 10 === 0) sample();
  }

  engine.setParams({ rain: 76, impervious: 78, greenRoof: 68, permeable: 56, tanks: 5 });
  for (let i = 0; i < 140; i++) {
    engine.step();
    if (i % 10 === 0) sample();
  }

  for (let i = 0; i < engine.depth.length; i += 7) sampled.push(engine.depth[i]);
  sampled.push(engine.riverLevel, engine.tankVolume.reduce((a, b) => a + b, 0), engine.trafficClock);

  return {
    hash: fnv1aHash(sampled),
    finalTime: engine.time,
    maxDepth: engine.metrics.maxDepth
  };
}

export interface SelfCheckResult {
  pass: boolean;
  seed: number;
  runs: Array<{ hash: string; finalTime: number; maxDepth: number }>;
  message: string;
}

export function runDeterminismChecks(seed = 20261222, times = 3): SelfCheckResult {
  const runs = Array.from({ length: times }, () => runScriptedScenario(seed));
  const first = runs[0]?.hash;
  const pass = runs.every((r) => r.hash === first);
  return {
    pass,
    seed,
    runs,
    message: pass
      ? `连续 ${times} 次脚本化运行哈希一致：${first}`
      : `检测到不确定性：${runs.map((r) => r.hash).join(' / ')}`
  };
}
