// Node test runner reporter: writes the run's results as JSON, in the shape scripts/test-summary.mjs reads
// (results per test file, and coverage totals and per file when coverage is on)
import path from 'node:path';

export default async function* resultsReporter(source) {
  const files = new Map();
  const failures = [];
  let coverage;
  const fileOf = (data) => path.relative(process.cwd(), data.file ?? 'unknown');

  for await (const { type, data } of source) {
    if ((type === 'test:pass' || type === 'test:fail') && data.nesting === 0 && data.details?.type !== 'suite') {
      const name = fileOf(data);
      const counts = files.get(name) ?? { path: name, passed: 0, failed: 0, skipped: 0 };
      if (data.skip || data.todo) counts.skipped += 1;
      else if (type === 'test:pass') counts.passed += 1;
      else { counts.failed += 1; failures.push(`${name} > ${data.name}`); }
      files.set(name, counts);
    }
    if (type === 'test:coverage') {
      const pct = (covered, total) => (total === 0 ? 100 : (100 * covered) / total);
      const shape = (f) => ({
        lines: pct(f.coveredLineCount, f.totalLineCount),
        branches: pct(f.coveredBranchCount, f.totalBranchCount),
        functions: pct(f.coveredFunctionCount, f.totalFunctionCount),
      });
      coverage = {
        totals: shape(data.summary.totals),
        files: data.summary.files.map((f) => ({ path: path.relative(process.cwd(), f.path), ...shape(f) })),
      };
    }
  }
  yield JSON.stringify({ runner: 'Node test runner', files: [...files.values()], failures, coverage }, null, 2);
}
