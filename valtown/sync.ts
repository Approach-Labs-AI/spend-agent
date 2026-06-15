// Spend Agent — Teller Sync Cron (15-minute interval)
import { runSync } from "./sync-engine.ts";

export default async function () {
  const result = await runSync();
  if (result.errors.length > 0) console.log("Sync errors:", result.errors.join("; "));
}