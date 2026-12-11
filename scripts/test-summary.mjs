// Writes the same CI job summary for every repository, whichever test runner it uses:
//   node scripts/test-summary.mjs node <results.json>
//   node scripts/test-summary.mjs vitest <vitest-results.json> [coverage/coverage-summary.json]
// Prints Markdown; the workflow appends it to $GITHUB_STEP_SUMMARY.
import { readFileSync } from 'node:fs';
import path from 'node:path';

const [mode, resultsFile, coverageFile] = process.argv.slice(2);
const read = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return undefined; } };

function fromVitest(results, coverage) {
  const files = (results?.testResults ?? []).map((file) => {
    const count = (statuses) => file.assertionResults.filter((a) => statuses.includes(a.status)).length;
    return {
      path: path.relative(process.cwd(), file.name),
      passed: count(['passed']),
      failed: count(['failed']) + (file.status === 'failed' && file.assertionResults.length === 0 ? 1 : 0), // a file that failed to load
      skipped: count(['skipped', 'pending', 'todo']),
    };
  });
  const failures = (results?.testResults ?? []).flatMap((file) =>
    file.assertionResults.filter((a) => a.status === 'failed').map((a) => `${path.relative(process.cwd(), file.name)} > ${a.fullName}`));
  const shape = (c) => ({ lines: c.lines.pct, branches: c.branches.pct, functions: c.functions.pct });
  return {
    runner: 'Vitest',
    files,
    failures,
    coverage: coverage && {
      totals: shape(coverage.total),
      files: Object.entries(coverage).filter(([key]) => key !== 'total').map(([file, c]) => ({ path: path.relative(process.cwd(), file), ...shape(c) })),
    },
  };
}

const report = mode === 'vitest' ? fromVitest(read(resultsFile), coverageFile && read(coverageFile)) : read(resultsFile);
const out = [];
if (!report || report.files.length === 0) {
  out.push('## Test report', '', '❌ No test results were produced. See the test step log.');
} else {
  const sum = (key) => report.files.reduce((n, f) => n + (f[key] ?? 0), 0);
  const tests = { passed: sum('passed'), failed: sum('failed'), skipped: sum('skipped') };
  const failedFiles = report.files.filter((f) => f.failed > 0).length;
  const line = (failed, passed, skipped, total) =>
    [failed ? `❌ **${failed} ${failed === 1 ? 'failure' : 'failures'}**` : '', `✅ **${passed} ${passed === 1 ? 'pass' : 'passes'}**`, skipped ? `⏭️ ${skipped} skipped` : '', `${total} total`]
      .filter(Boolean).join(' · ');
  const pct = (n) => `${Number(n).toFixed(1)}%`;

  out.push(`## Test report (${report.runner})`, '', '### Summary', '');
  out.push(`- **Test Files:** ${line(failedFiles, report.files.length - failedFiles, 0, report.files.length)}`);
  out.push(`- **Test Results:** ${line(tests.failed, tests.passed, tests.skipped, tests.passed + tests.failed + tests.skipped)}`);
  if (report.coverage) {
    const t = report.coverage.totals;
    out.push(`- **Coverage:** lines ${pct(t.lines)} · branches ${pct(t.branches)} · functions ${pct(t.functions)}`);
  }
  if (report.failures.length > 0) {
    out.push('', '### Failed tests', '', ...report.failures.map((f) => `- ❌ ${f}`));
  }
  if (report.coverage) {
    out.push('', '<details><summary>Coverage by file</summary>', '', '| File | Lines | Branches | Functions |', '| --- | ---: | ---: | ---: |');
    for (const f of [...report.coverage.files].sort((a, b) => a.path.localeCompare(b.path))) {
      out.push(`| ${f.path} | ${pct(f.lines)} | ${pct(f.branches)} | ${pct(f.functions)} |`);
    }
    out.push('', '</details>');
  }
}
console.log(out.join('\n'));
