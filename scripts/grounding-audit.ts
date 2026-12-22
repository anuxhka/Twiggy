// Runs the grounding check over every Genie reply saved by the evals, to see
// how often it fires and whether it flags anything legitimate.
// Usage: npx tsx scripts/grounding-audit.ts
import { readFileSync } from "node:fs";
import { findUngroundedDishes } from "../server/agent/grounding.js";

const dishNames: string[] = JSON.parse(readFileSync("data/dishes.json", "utf8")).map((d: { name: string }) => d.name);
let replies = 0;
let flagged = 0;
for (const file of ["evals/results/transcripts.jsonl", "evals/results/scenario-transcripts.jsonl"]) {
  for (const line of readFileSync(file, "utf8").split("\n").filter(Boolean)) {
    const t = JSON.parse(line) as { id: string | number; turns: { reply: string }[] };
    for (const turn of t.turns) {
      replies++;
      const hits = findUngroundedDishes(turn.reply, dishNames);
      if (hits.length) {
        flagged++;
        console.log(`#${t.id}: ${JSON.stringify(hits)}  <- "${turn.reply.slice(0, 140).replace(/\n/g, " / ")}"`);
      }
    }
  }
}
console.log(`\n${flagged} of ${replies} replies flagged`);
