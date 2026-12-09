// Worker thread: holds one dataset in DuckDB and answers queries. Lets the eval stop a runaway query by
// terminating the thread (the blocking DuckDB build can't be interrupted from the same thread).
import { parentPort, workerData } from "node:worker_threads";
import { openDataset } from "./datasets.js";

const ds = await openDataset(workerData.dataset);
parentPort.postMessage({ ready: true, tables: ds.tables });
parentPort.on("message", async ({ id, sql }) => {
  try { parentPort.postMessage({ id, result: await ds.db.query(sql) }); }
  catch (e) { parentPort.postMessage({ id, error: String(e?.message ?? e) }); }
});
