// Runs the grounding check over every Genie reply saved by the evals, to see
// how often it fires and whether it flags anything legitimate.
// Usage: npx tsx scripts/grounding-audit.ts
import { existsSync, readFileSync } from "node:fs";
import { findUngroundedDishes } from "../server/agent/grounding.js";

const dishNames: string[] = JSON.parse(readFileSync("data/dishes.json", "utf8")).map((d: { name: string }) => d.name);
const restaurantNames: string[] = JSON.parse(readFileSync("data/restaurants.json", "utf8")).map((r: { name: string }) => r.name);
let replies = 0;
let flagged = 0;
// Transcripts are written by the eval runs and are not committed (see .gitignore).
const files = ["evals/results/transcripts.jsonl", "evals/results/scenario-transcripts.jsonl"].filter(existsSync);
if (files.length === 0) {
  console.error("No transcripts yet: run `npm run evals` (and `npm run evals:scenarios`) first.");
  process.exit(1);
}
for (const file of files) {
  for (const line of readFileSync(file, "utf8").split("\n").filter(Boolean)) {
    const t = JSON.parse(line) as { id: string | number; turns: { reply: string }[] };
    for (const turn of t.turns) {
      replies++;
      const hits = findUngroundedDishes(turn.reply, dishNames, restaurantNames);
      if (hits.length) {
        flagged++;
        console.log(`#${t.id}: ${JSON.stringify(hits)}  <- "${turn.reply.slice(0, 140).replace(/\n/g, " / ")}"`);
      }
    }
  }
}
console.log(`\n${flagged} of ${replies} replies flagged`);
