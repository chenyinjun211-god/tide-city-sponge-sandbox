import { SimulationEngine } from '../src/sim/engine.ts';

const seed = 20261222;
const make = (sponge: boolean) => new SimulationEngine(seed, {
  rain: 94,
  impervious: 84,
  greenRoof: sponge ? 72 : 0,
  permeable: sponge ? 58 : 0,
  tanks: sponge ? 5 : 0
});

const baseline = make(false);
const proactive = make(true);
const reactive = make(false);

const log = (name: string, e: SimulationEngine) => {
  const m = e.metrics;
  console.log(
    name.padEnd(11),
    `t=${m.t.toFixed(1).padStart(5)}`,
    `area=${m.floodedArea.toFixed(0).padStart(5)}`,
    `depth=${(m.maxDepth * 100).toFixed(1).padStart(5)}cm`,
    `eff=${(m.efficiency * 100).toFixed(1).padStart(5)}%`,
    `energy=${String(m.energy).padStart(3)}`,
    `river=${m.riverLevel.toFixed(2)}`,
    `tank=${m.tankStored.toFixed(0)}`
  );
};

for (let i = 0; i < 100; i++) {
  baseline.step(0.25);
  proactive.step(0.25);
  reactive.step(0.25);
}
console.log('--- peak before reactive intervention ---');
log('baseline', baseline);
log('proactive', proactive);
log('reactive-before', reactive);

reactive.setParams({ rain: 58, impervious: 84, greenRoof: 72, permeable: 58, tanks: 5 });
baseline.setParams({ rain: 58, impervious: 84, greenRoof: 0, permeable: 0, tanks: 0 });

for (let i = 0; i < 48; i++) {
  baseline.step(0.25);
  reactive.step(0.25);
  if (i % 12 === 11) {
    log('baseline', baseline);
    log('reactive', reactive);
  }
}
