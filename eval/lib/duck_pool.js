// A dataset's DuckDB in a worker thread, with a query timeout: on timeout the worker is terminated and a fresh
// one loads the dataset again, and the query fails with a message the agent can act on (as on the website).
import { Worker } from "node:worker_threads";

export const QUERY_TIMEOUT_MS = 20_000;

export async function openWorkerDb(dataset) {
  let worker, tables, seq = 0;
  const pending = new Map();
  let chain = Promise.resolve(); // one query at a time, like the browser's single connection

  async function start() {
    worker = new Worker(new URL("./duck_worker.js", import.meta.url), { workerData: { dataset } });
    worker.on("message", (m) => {
      const p = pending.get(m.id); if (!p) return;
      pending.delete(m.id);
      m.error ? p.reject(new Error(m.error)) : p.resolve(m.result);
    });
    worker.on("error", (e) => { for (const p of pending.values()) p.reject(e); pending.clear(); });
    tables = await new Promise((res, rej) => {
      worker.once("message", (m) => (m.ready ? res(m.tables) : rej(new Error("worker failed"))));
      worker.once("error", rej);
    });
  }
  await start();

  function once(sql) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(async () => {
        pending.delete(id);
        await worker.terminate();
        await start();
        reject(new Error(`Query stopped: it took longer than ${QUERY_TIMEOUT_MS / 1000} s. Try a simpler or more selective query.`));
      }, QUERY_TIMEOUT_MS);
      pending.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      worker.postMessage({ id, sql });
    });
  }

  return {
    get tables() { return tables; },
    db: { query: (sql) => (chain = chain.then(() => once(sql), () => once(sql))) },
    close: () => worker.terminate(),
  };
}
