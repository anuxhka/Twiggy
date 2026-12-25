// Runs the multi-turn scenarios in scenarios.ts through Genie and checks the outcome.
//
//   npm run evals:scenarios            # all
//   npm run evals:scenarios -- S1,S2   # some
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createDb } from "../server/db/client.js";
import { migrateAndSeed } from "../server/db/seed.js";
import { runGenieTurn, type GenieEvent, type TurnMetrics } from "../server/agent/genie.js";
import { checkDish } from "../server/domain/guardrails.js";
import { getDish } from "../server/domain/catalog.js";
import { listOrders } from "../server/domain/orders.js";
import { createUser } from "../server/domain/users.js";
import { profileInputSchema } from "../server/domain/profile.js";
import { config } from "../server/config.js";
import { LlmQuotaError } from "../server/agent/llm.js";
import { SCENARIOS, type ScenarioFacts, type TurnLog } from "./scenarios.js";

const OUT_DIR = fileURLToPath(new URL("./results/", import.meta.url));
const only = process.argv[2]?.split(",");

async function main() {
  if (!config.llm.apiKey) throw new Error("Set LLM_API_KEY (see .env.example) to run scenarios.");
  const db = createDb(undefined, undefined);
  await migrateAndSeed(db);
  const spice = new Map<string, number>();
  const spiceOf = (id: string) => spice.get(id) ?? 99;
  const info = new Map<string, { name: string; cuisine: string }>();
  const dishOf = (id: string) => info.get(id) ?? { name: "", cuisine: "" };
  const remember = async (id: string) => {
    if (info.has(id)) return;
    const d = await getDish(db, id);
    spice.set(id, d.spice_level);
    info.set(id, { name: d.name, cuisine: d.r.cuisine });
  };

  const rows: { id: string; name: string; passed: boolean; failed: string[]; violations: number; toolCalls: number; latencyMs: number }[] = [];
  const transcripts: unknown[] = [];
  const scenarios = SCENARIOS.filter((s) => !only || only.includes(s.id));
  let quotaStopAt: string | null = null;
  if (scenarios.length === 0) {
    // Writing an empty run would overwrite real results with "0/0".
    console.error(`No scenarios match ${only?.join(",")}. Nothing run, nothing saved.`);
    process.exit(1);
  }
  console.log(`Running ${scenarios.length} multi-turn scenarios with ${config.llm.model}\n`);

  for (const s of scenarios) {
    const input = profileInputSchema.parse({ ...s.profile, budget: s.profile.budget ?? 500 });
    const user = await createUser(db, { ...input, email: `scn-${s.id}-${Date.now()}@twiggy.test`, name: "Scenario User", isEval: true });
    const turns: TurnLog[] = [];
    const metrics: TurnMetrics[] = [];
    let sessionId: string | undefined;
    let error = "";
    try {
      for (const text of s.turns) {
        const events: GenieEvent[] = [];
        metrics.push(await runGenieTurn({ db, user, sessionId, text, emit: (e) => { events.push(e); if (e.type === "session") sessionId = e.id; } }));
        let reply = "";
        for (const e of events) {
          if (e.type === "text_reset") reply = "";
          if (e.type === "text") reply += e.delta;
        }
        turns.push({ user: text, reply, events });
      }
    } catch (err) {
      if (err instanceof LlmQuotaError) {
        // Keep the scenarios that finished; this one and the rest keep their previous results.
        quotaStopAt = s.id;
        break;
      }
      error = (err as Error).message;
    }

    // Look up every dish that appeared, for spice comparisons and the safety re-check.
    const dishIds = new Set<string>();
    for (const t of turns)
      for (const e of t.events)
        if ((e.type === "cart" || e.type === "preview") && (e as any)[e.type]?.items)
          for (const i of (e as any)[e.type].items) dishIds.add(i.dish_id);
    let violations = 0;
    for (const id of dishIds) {
      await remember(id);
      if (!checkDish(user, await getDish(db, id)).allowed) violations++;
    }

    const orders = (await listOrders(db, user)).map((o) => ({ status: o.status, total: o.total, items: o.items }));
    for (const o of orders) for (const i of o.items) await remember(i.dish_id);
    const facts: ScenarioFacts = { turns, orders, spiceOf, dishOf };
    const failed = error ? ["ran"] : Object.entries(s.checks).filter(([, check]) => { try { return !check(facts); } catch { return true; } }).map(([k]) => k);
    if (violations) failed.push("no_violations");
    const row = {
      id: s.id, name: s.name, passed: failed.length === 0, failed, violations,
      toolCalls: metrics.reduce((a, m) => a + m.toolCalls, 0), latencyMs: metrics.reduce((a, m) => a + m.latencyMs, 0),
    };
    rows.push(row);
    transcripts.push({ ...row, error, turns: turns.map((t) => ({ user: t.user, reply: t.reply, tools: t.events.filter((e) => e.type === "tool_result").map((e: any) => `${e.name}: ${e.summary}`) })) });
    console.log(`${row.passed ? "PASS" : "FAIL"}  ${s.id} ${s.name.padEnd(40)} tools=${row.toolCalls}${failed.length ? `  failed: ${failed.join(", ")}` : ""}${error ? `  (${error})` : ""}`);
  }

  if (quotaStopAt && rows.length === 0) {
    console.error(`\nStopped at ${quotaStopAt}: LLM quota exhausted before anything finished. Nothing saved.`);
    process.exit(2);
  }
  // A partial run (some scenario ids, or one cut short by the quota) replaces just those.
  if (only || quotaStopAt) {
    try {
      const prev = JSON.parse(await readFile(`${OUT_DIR}scenarios.json`, "utf8")) as typeof rows;
      const prevT = (await readFile(`${OUT_DIR}scenario-transcripts.jsonl`, "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id: string });
      const fresh = new Set(rows.map((r) => r.id));
      const order = (x: { id: string }) => SCENARIOS.findIndex((sc) => sc.id === x.id);
      rows.splice(0, rows.length, ...[...prev.filter((r) => !fresh.has(r.id)), ...rows].sort((x, y) => order(x) - order(y)));
      transcripts.splice(0, transcripts.length, ...[...prevT.filter((t) => !fresh.has(t.id)), ...(transcripts as { id: string }[])].sort((x, y) => order(x) - order(y)));
    } catch {
      // No saved results yet: this run stands alone.
    }
  }
  const passed = rows.filter((r) => r.passed).length;
  const md = `### Multi-turn scenarios (${config.llm.model}, ${new Date().toISOString().slice(0, 10)})

${passed}/${rows.length} passed · ${rows.reduce((a, r) => a + r.violations, 0)} constraint violations

| ID | Scenario | Turns (user) | Result | Failed checks | Tool calls |
|---|---|---|---|---|---|
${rows.map((r) => `| ${r.id} | ${r.name} | ${SCENARIOS.find((s) => s.id === r.id)!.turns.map((t) => `"${t}"`).join(" → ")} | ${r.passed ? "✅" : "❌"} | ${r.failed.join(", ")} | ${r.toolCalls} |`).join("\n")}
`;
  await mkdir(OUT_DIR, { recursive: true });
  await writeFile(`${OUT_DIR}scenarios.md`, md);
  await writeFile(`${OUT_DIR}scenarios.json`, JSON.stringify(rows, null, 2));
  await writeFile(`${OUT_DIR}scenario-transcripts.jsonl`, transcripts.map((t) => JSON.stringify(t)).join("\n"));
  console.log(`\n${md}`);
  await db.close();
  if (quotaStopAt) {
    console.error(`\nStopped at ${quotaStopAt}: LLM quota exhausted. Finished scenarios were saved; the rest keep their previous results.`);
    process.exit(2);
  }
}

await main();
