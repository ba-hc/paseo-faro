export async function runJobs(jobs, run, limit = 5) {
  const queue = [...jobs];
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) {
      const job = queue.shift();
      await run(job);
    }
  });
  await Promise.all(workers);
}

export async function withRetry(run, attempts = 3) {
  let last;
  for (let i = 0; i < attempts; i++) {
    try { return await run(); } catch (error) { last = error; }
  }
  throw last;
}
