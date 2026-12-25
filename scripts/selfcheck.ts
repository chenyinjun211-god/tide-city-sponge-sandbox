import { runDeterminismChecks } from '../src/sim/selfcheck.ts';

const result = runDeterminismChecks(20261222, 3);
console.log(result.pass ? 'DETERMINISM_CHECK_PASS' : 'DETERMINISM_CHECK_FAIL');
console.log(result.message);
for (const [i, run] of result.runs.entries()) {
  console.log(`#${i + 1} ${run.hash} time=${run.finalTime.toFixed(2)} maxDepth=${run.maxDepth.toFixed(4)}`);
}
process.exit(result.pass ? 0 : 1);
