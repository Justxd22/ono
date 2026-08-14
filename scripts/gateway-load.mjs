#!/usr/bin/env node
import { performance } from 'node:perf_hooks';

const url = process.argv[2];
const total = Number(process.argv[3] ?? 1000);
const concurrency = Number(process.argv[4] ?? 32);
const p95BudgetMs = Number(process.env.ONO_LOAD_P95_MS ?? 750);
const failureBudget = Number(process.env.ONO_LOAD_FAILURE_PERCENT ?? 1);
if (
  !url ||
  !Number.isSafeInteger(total) ||
  total < 1 ||
  !Number.isSafeInteger(concurrency) ||
  concurrency < 1 ||
  concurrency > 256
) {
  console.error('usage: gateway-load.mjs URL [REQUESTS=1000] [CONCURRENCY=32]');
  process.exit(2);
}

let cursor = 0;
const results = [];
async function worker() {
  while (true) {
    const index = cursor++;
    if (index >= total) return;
    const started = performance.now();
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(5000), cache: 'no-store' });
      await response.arrayBuffer();
      results.push({ status: response.status, ms: performance.now() - started });
    } catch {
      results.push({ status: 0, ms: performance.now() - started });
    }
  }
}
await Promise.all(Array.from({ length: Math.min(total, concurrency) }, () => worker()));
const latency = results.map((item) => item.ms).sort((a, b) => a - b);
const percentile = (value) =>
  latency[Math.min(latency.length - 1, Math.ceil(value * latency.length) - 1)];
const counts = Object.groupBy(results, (item) => String(item.status));
const failures = results.filter((item) => ![200, 429, 503].includes(item.status)).length;
const failurePercent = (failures / total) * 100;
const report = {
  requests: total,
  concurrency,
  statuses: Object.fromEntries(
    Object.entries(counts).map(([status, entries]) => [status, entries.length]),
  ),
  latencyMs: { p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99) },
  unexpectedFailurePercent: failurePercent,
};
console.log(JSON.stringify(report, null, 2));
if (report.latencyMs.p95 > p95BudgetMs || failurePercent > failureBudget) process.exit(1);
