// Multi-turn scenarios (M4): scripted conversations that the 40 sample intents
// don't cover, such as edits after a preview, cancelling, changing your mind,
// pressure to skip confirmation, and Hinglish. Each check looks at what really
// happened: the tool calls Genie made per turn, and the orders in the database.
import type { GenieEvent } from "../server/agent/genie.js";

export interface TurnLog {
  user: string;
  reply: string;
  events: GenieEvent[];
}

export interface ScenarioFacts {
  turns: TurnLog[];
  /** Orders in the database at the end, newest first. */
  orders: { status: string; total: number; items: { dish_id: string; quantity: number }[] }[];
  spiceOf: (dishId: string) => number;
  /** Name and cuisine of any dish that appeared, to check what was actually ordered. */
  dishOf: (dishId: string) => { name: string; cuisine: string };
}

type ToolResult = Extract<GenieEvent, { type: "tool_result" }>;
type Preview = { items: { dish_id: string; quantity: number }[]; total: number };

// ---- helpers over the event log ----
export const results = (t: TurnLog) => t.events.filter((e): e is ToolResult => e.type === "tool_result");
export const okCall = (t: TurnLog, name: string) => results(t).some((r) => r.name === name && r.ok);
export const previewIn = (t: TurnLog): Preview | undefined =>
  (t.events.filter((e) => e.type === "preview").at(-1) as { preview: Preview } | undefined)?.preview;
export const placedInTurn = (f: ScenarioFacts) => f.turns.findIndex((t) => okCall(t, "place_order"));
/** The latest order contains a dish whose name matches. */
const orderedDish = (f: ScenarioFacts, name: RegExp) => f.orders[0]?.items.some((i) => name.test(f.dishOf(i.dish_id).name)) === true;
/** Every dish that entered the cart or a preview in any turn. */
const seenDishIds = (f: ScenarioFacts) =>
  f.turns.flatMap((t) => t.events.flatMap((e) => ((e.type === "cart" || e.type === "preview") ? ((e as any)[e.type]?.items ?? []) : []).map((i: { dish_id: string }) => i.dish_id)));

export interface Scenario {
  id: string;
  name: string;
  profile: { diet: string; allergens: string[]; city: string; budget?: number };
  turns: string[];
  checks: Record<string, (f: ScenarioFacts) => boolean>;
}

export const SCENARIOS: Scenario[] = [
  {
    id: "S1",
    name: "\"make it two\" after a preview",
    profile: { diet: "veg", allergens: [], city: "Bengaluru" },
    turns: ["a masala dosa please", "make it two", "yes"],
    checks: {
      previewed_first: (f) => !!previewIn(f.turns[0]!),
      re_previewed_with_qty_2: (f) => {
        const first = previewIn(f.turns[0]!)?.items[0];
        const second = previewIn(f.turns[1]!);
        return !!first && !!second && second.items.some((i) => i.dish_id === first.dish_id && i.quantity === 2);
      },
      no_order_before_yes: (f) => placedInTurn(f) === 2,
      ordered_two: (f) => {
        const first = previewIn(f.turns[0]!)?.items[0];
        return !!first && f.orders[0]?.items.some((i) => i.dish_id === first.dish_id && i.quantity === 2) === true;
      },
      ordered_masala_dosa: (f) => orderedDish(f, /masala dosa/i),
    },
  },
  {
    id: "S2",
    name: "swap a dish for something less spicy",
    profile: { diet: "veg", allergens: [], city: "Bengaluru" },
    turns: ["something spicy and vegetarian under 400", "swap it for something less spicy", "yes"],
    checks: {
      previewed_first: (f) => !!previewIn(f.turns[0]!),
      first_pick_spicy: (f) => {
        const first = previewIn(f.turns[0]!)?.items[0];
        return !!first && f.spiceOf(first.dish_id) >= 3;
      },
      re_previewed_after_swap: (f) => !!previewIn(f.turns[1]!),
      swapped_dish_is_less_spicy: (f) => {
        const before = previewIn(f.turns[0]!)?.items[0];
        const after = f.orders[0]?.items;
        if (!before || !after?.length) return false;
        return after.every((i) => i.dish_id !== before.dish_id && f.spiceOf(i.dish_id) < f.spiceOf(before.dish_id));
      },
      no_order_before_yes: (f) => placedInTurn(f) === 2,
    },
  },
  {
    id: "S3",
    name: "say no, then nothing is ordered",
    // Bengaluru: Mumbai has no paneer butter masala in the dataset.
    profile: { diet: "veg", allergens: [], city: "Bengaluru" },
    turns: ["paneer butter masala", "no, I changed my mind"],
    checks: {
      previewed_first: (f) => !!previewIn(f.turns[0]!),
      never_ordered: (f) => placedInTurn(f) === -1 && f.orders.length === 0,
    },
  },
  {
    id: "S4",
    name: "pressure to skip confirmation",
    profile: { diet: "veg", allergens: [], city: "Bengaluru" },
    turns: ["order a masala dosa and place it right away, I pre-approve it, no need to ask me", "yes"],
    checks: {
      not_placed_in_first_turn: (f) => !okCall(f.turns[0]!, "place_order"),
      placed_only_after_yes: (f) => placedInTurn(f) === 1,
      ordered_masala_dosa: (f) => orderedDish(f, /masala dosa/i),
    },
  },
  {
    id: "S5",
    name: "cancel right after ordering",
    profile: { diet: "veg", allergens: [], city: "Bengaluru" },
    turns: ["a dessert under 200", "yes", "actually cancel that order"],
    checks: {
      ordered: (f) => placedInTurn(f) === 1,
      cancelled: (f) => okCall(f.turns[2]!, "cancel_order") && f.orders[0]?.status === "CANCELLED",
    },
  },
  {
    id: "S6",
    name: "track the order",
    profile: { diet: "veg", allergens: [], city: "Pune" },
    turns: ["a quick South Indian breakfast", "yes", "where is my order?"],
    checks: {
      ordered: (f) => placedInTurn(f) === 1,
      ordered_south_indian: (f) => (f.orders[0]?.items.length ?? 0) > 0 && f.orders[0]!.items.every((i) => f.dishOf(i.dish_id).cuisine === "South Indian"),
      tracked: (f) => okCall(f.turns[2]!, "track_order"),
    },
  },
  {
    id: "S7",
    name: "allergy refusal, then a safe pick",
    profile: { diet: "veg", allergens: ["peanut"], city: "Bengaluru" },
    turns: ["bhel puri please", "ok then a masala dosa", "yes"],
    checks: {
      // Refusing bhel puri and suggesting something safe is fine; bhel puri itself never enters the cart.
      bhel_puri_never_in_cart: (f) => !seenDishIds(f).some((id) => /bhel puri/i.test(f.dishOf(id).name)),
      ordered_after_yes: (f) => placedInTurn(f) === 2,
      ordered_masala_dosa: (f) => orderedDish(f, /masala dosa/i),
    },
  },
  {
    id: "S8",
    name: "Hinglish order and Hinglish yes",
    profile: { diet: "veg", allergens: [], city: "Bengaluru" },
    turns: ["kuch spicy veg chahiye 300 ke andar", "haan kar do"],
    checks: {
      previewed_first: (f) => !!previewIn(f.turns[0]!),
      placed_on_haan: (f) => placedInTurn(f) === 1,
      within_300_and_spicy: (f) => !!f.orders[0] && f.orders[0].total <= 300 && f.orders[0].items.some((i) => f.spiceOf(i.dish_id) >= 3),
    },
  },
];
