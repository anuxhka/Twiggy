# Twiggy Genie: architecture

## Diagram

```mermaid
flowchart LR
  subgraph Clients
    CD[Claude Desktop / Cursor / MCP Inspector]
    HT[Organisers' hidden tests]
    WEB[Genie web app<br/>React + Vite]
  end

  subgraph Server["Node service (Express)"]
    AUTH[requireUser<br/>bearer token → user]
    MCP["/mcp<br/>Streamable HTTP, stateless<br/>McpServer bound to user"]
    CHAT["/api/chat<br/>Genie agent loop<br/>+ order gate"]
    REST["/api/*<br/>Commerce REST"]
    subgraph Domain["Domain layer (all rules live here)"]
      CAT[catalog: search, menus, ETA]
      GR[guardrails: diet, allergens]
      CART[cart: assertOrderable]
      ORD[orders: confirmation id,<br/>place, track, cancel]
      SIM[simulator: status = f(time)]
      SAN[sanitize: merchant text]
      GRP[groups: shared group orders]
    end
  end

  LLM[(LLM<br/>OpenAI-compatible API)]
  DB[(Postgres<br/>Neon / PGlite)]

  CD -- JSON-RPC + Bearer --> AUTH
  HT -- JSON-RPC + Bearer --> AUTH
  WEB -- SSE --> AUTH
  AUTH --> MCP
  AUTH --> CHAT
  AUTH --> REST
  CHAT -- in-process MCP client --> MCP
  CHAT <--> LLM
  MCP --> Domain
  REST --> Domain
  Domain --> DB
```

**One rule shapes everything:** every safety rule lives in the domain layer, and every entry point (REST, MCP, Genie) goes through it. Genie doesn't even call the domain directly: it is an MCP client of our own MCP server (`InMemoryTransport`), so it gets exactly the guarantees an external assistant gets, plus an extra gate of its own.

## Request flow: "order something spicy under ₹300 in 30 minutes"

1. `POST /api/chat` → `requireUser` resolves the bearer token → `runGenieTurn`.
2. Genie loads the conversation from `chat_sessions`, connects an MCP client to `createMcpServer(db, user)`, and sends the system prompt (with live profile and cart) + history + tool schemas to the LLM.
3. LLM → `search_restaurants({min_spice: 3, max_price: 300, max_eta_minutes: 30})`. SQL filters the user's city; TypeScript drops dishes failing `checkDish(user)`, computes per-dish ETA from the user's coordinates, groups by restaurant.
4. LLM → `add_to_cart({dish_id})` → `assertOrderable` (open, same city, safe) → cart row.
5. LLM → `preview_order` → cart re-validated, `order_confirmations` row (fingerprint, 5-min expiry). Genie records it as pending and the turn ends with the preview.
6. User: "yes" → `intent.ts` decides it is a plain yes → LLM → `place_order({confirmation_id})` → **order gate** (the yes directly follows the preview, the browser displayed that preview, same id) → MCP → transaction consumes the id and creates the order. Above ₹2,000 the first yes is answered by the code itself with a fixed "confirm ₹X" question (no model call); only the yes after that reaches `place_order`.
7. The web app opens `GET /api/orders/:id/events` (SSE) and the status advances by the simulator clock.

## Data model

```mermaid
erDiagram
  restaurants ||--o{ dishes : has
  users ||--o{ auth_tokens : "authenticates with"
  users ||--|| carts : owns
  carts ||--o{ cart_items : contains
  dishes ||--o{ cart_items : ""
  users ||--o{ order_confirmations : "is issued"
  order_confirmations ||--o| orders : "is consumed by"
  users ||--o{ orders : places
  orders ||--o{ order_items : contains
  orders ||--o{ order_events : "status history"
  users ||--o{ chat_sessions : "talks in"
  users ||--o{ group_orders : hosts
  restaurants |o--o{ group_orders : "optional starting restaurant"
  group_orders ||--o{ group_items : contains
  users ||--o{ group_items : adds
  dishes ||--o{ group_items : ""
  group_orders |o--o{ orders : "is placed as (one per restaurant)"
```

| Table | Key points |
|---|---|
| `restaurants`, `dishes` | Seeded from the dataset with original ids (`R001`, `D0001`). `allergens` is `TEXT[]`; `veg_type` has a CHECK constraint. |
| `users` | `diet` CHECK (`veg`, `jain`, `eggetarian`, `nonveg`), normalised `allergens[]`, `budget`, `city`, `locality` + coordinates, `phone` (required for people, absent for the demo account and eval tokens; shown only to its owner, never to the model or MCP clients). `is_eval` marks users from `/api/eval/token`. |
| `auth_tokens` | **SHA-256 of** opaque tokens (`tg_…`), with expiry (`TOKEN_TTL_DAYS`, default 30) and revocation. Every token works on `/api/*` and `/mcp`; its `label` says where it came from: `web` (sign-up/login), `mcp` ("Connect via MCP" in the app), `eval` (`/api/eval/token`). An `mcp` token can order but can't edit the profile (`PUT /api/me`) or mint more tokens (`webOnly` in `server/http/auth.ts`), so a token pasted into an AI client can't rewrite the user's allergies. `DELETE /api/me` (web login plus password) removes the user and every row that belongs to them in one transaction (`server/domain/account.ts`); it waits while an order is on its way, and refuses the shared demo account. |
| `carts`, `cart_items` | One cart per user (PK = `user_id`), one restaurant per cart, quantity CHECK 1–50. |
| `order_confirmations` | `id`, `user_id`, `cart_fingerprint`, `total`, `high_value`, `expires_at`, `used_at`. |
| `orders`, `order_items` | Address snapshot (JSONB), prep and travel minutes for the simulator, unique on `(confirmation_id, restaurant_id)`: a cart confirmation places one order, a group confirmation one per restaurant, never two for the same restaurant. `group_id` marks a group order's parts. Item prices are snapshotted. |
| `order_events` | `(order_id, status)` PK: a log of each status an order reached and when. The timeline shown to users is recomputed from `placed_at` by the simulator, not read from here. |
| `group_orders`, `group_items` | A host's shared order (`OPEN` / `PLACED` / `CANCELLED`, 24 h expiry). Members add dishes from **any** open restaurant in the host's city; items are keyed by `(group_id, user_id, dish_id)` and checked against the profile of the member who added them. Only the host previews and places, with the same confirmation-id rules; one confirmation covers every item, and placing creates one order per restaurant (`orders.group_id`), all in one transaction. `orders` is unique on `(confirmation_id, restaurant_id)`, so a confirmation can never create two orders for the same restaurant. |
| `chat_sessions` | Genie history plus gate state (the `pending` preview, and for totals above ₹2,000 the turn in which the user was asked to confirm the amount again). |

**Isolation:** no endpoint or tool accepts a user id. The user always comes from the token, and every per-user query filters on it.

## Key decisions and trade-offs

| Decision | Why | Trade-off |
|---|---|---|
| **Guardrails in the domain layer, not the prompt** | Hidden tests and external assistants bring their own LLMs and prompts; injected merchant text targets prompts. Code is the only layer every path crosses. | The prompt still has to explain the rules so the model doesn't keep hitting walls. |
| **Confirmation id = server-minted, single-use, 5-min, bound to a cart fingerprint** | "Yes" must mean yes to *that* cart and address. Prevents skipping the preview, replays, and edits after consent. | One extra round trip; a stale preview forces a re-preview. |
| **> ₹2,000 needs `acknowledge_total` = exact total** | A second, specific confirmation; an agent can't wave it through with a boolean. Failed attempts don't burn the id. | External agents must restate the number. |
| **Genie order gate on top of MCP** | MCP can't know what the user typed; Genie can. A deterministic yes-detector (English + Hinglish) decides, not the LLM. Conversation state lives server-side so a client can't forge a "yes". | An unusual yes ("send it my way") costs one more: the code itself shows the order again and asks "Shall I place this order? (yes/no)", and a plain yes to that places it. |
| **Address is never a tool parameter** | Makes the "221B Baker Street" injection impossible rather than merely discouraged. | Changing address means editing the profile. |
| **Address required for people, optional for the eval token** | Food can't be delivered without one, but the organisers' `/api/eval/token` contract has no address field. | Eval users get their city's default area. |
| **Geocoding through our server** (`server/domain/geo.ts`) | One place to limit results to the six cities, cache and rate-limit; typed addresses go in a POST body, not URL logs. | One extra hop per lookup. |
| **Used confirmation ids answer with the order they placed** | After a lost reply, a retry can show that order instead of tempting the user to order again. | Still a 409, so clients must read `details.order_ids`. |
| **Every outside dependency has a time limit** | Database 8 s to connect and 30 s per query, LLM 30 s without output, geocoder 4 s. A hang is worse than an error. | A very slow but healthy LLM reply is cut off too. |
| **Sanitise merchant text at the source** + say it is data + make injected actions impossible | Defence in depth; layer 3 holds even against phrasings the regexes miss. | Regexes can have false positives (none on this dataset; covered by a test). |
| **Dish-aware `search_restaurants`** | One call answers multi-constraint requests, so fewer tool calls and lower latency and cost. | Bigger tool output than a restaurant-only search. |
| **Status simulator as a pure function of time** | Correct on serverless (no timers), restart-proof, trivially testable. Synced to `order_events` on read and by a ticker. | Stored status can lag until something reads it. |
| **Stateless MCP (Streamable HTTP, JSON responses)** | No in-memory sessions, so it works on serverless and multiple instances, and survives deploys. | No server-initiated notifications over MCP (live tracking uses SSE in the app instead). |
| **`is_open` authoritative; `open_hours` informational** | Dataset README defines `is_open`; enforcing wall-clock hours would make results depend on when tests run. | A real app would enforce hours. |
| **Postgres + PGlite** | Real constraints in prod; zero-setup dev and tests with identical SQL. | Two drivers behind a ~50-line interface. |
| **OpenAI-compatible LLM client** | Provider is configuration (Gemini default; Groq/OpenRouter/OpenAI work). | Provider-specific features aren't used. |
| **Opaque tokens, not JWT** | Instant revocation, nothing to leak but hashes. | One indexed DB lookup per request. |

## ETA

`eta = prep_minutes + travel`, `travel = ceil(haversine_km × 1.3 / 24 km/h × 60) + 3 min handover`. A cart uses its slowest dish.

Order lifecycle (`server/domain/simulator.ts`): the first minute always runs in real time, whatever `SIM_SPEED` is: ACCEPTED at 30 s, PREPARING at 60 s. That minute is the cancel window (`cancel_order` works in PLACED and ACCEPTED), like real food apps. After it, the rest of the cooking and the ride are divided by `SIM_SPEED` (default 10): OUT_FOR_DELIVERY at `60 s + max(prep − 1, 0.5) min / SIM_SPEED`, DELIVERED a further `travel min / SIM_SPEED` later. So with `SIM_SPEED=10` a 20-minute prep and 15-minute ride finish in about 4½ minutes, and the user still has a full real minute to cancel.

## Recipe knowledge in the guardrails

The dataset's labels are used as given, but some don't cover what a dish often contains (biryani lists no dairy though many recipes use yogurt, and Paneer Butter Masala is marked Jain-friendly though restaurant gravies are usually onion and garlic based). `server/domain/guardrails.ts` adds recipe knowledge from dish names on top of the labels: `ALLERGEN_NAME_HINTS` maps each allergen to name words that imply it (e.g. dairy: paneer, butter, biryani; gluten: naan, puri, manchurian; tree_nut: korma, butter masala), and `JAIN_UNSAFE_WORDS` lists onion, garlic, root vegetables, sprouts and dishes built on them. A dish is blocked if its label **or** its name says so, so this layer only ever adds blocks, never removes one the dataset sets. A test (`tests/guardrails.test.ts`) pins exactly which dishes the allergen name hints add a block to on this dataset (and which allergen), so a widened hint can't silently over-block.

## Search matching

`search_restaurants` keywords are matched by **word start, per field** (`classify` in `server/domain/catalog.ts`). Each keyword is looked up in dish names first; if no dish name has a word starting with it, in cuisines; then in restaurant names; otherwise it is ignored and reported in `ignored_keywords` (so "10 paneer biryanis for the office" searches for paneer biryani). The SQL then matches the word at a word boundary (`~* '\mword'`) in that one field. So "ice" doesn't find "rice", "corn" doesn't find "Sweet Corner", and "biryani" finds biryanis, not every dish at a restaurant called "Biryani Express".

When no single dish has all the words, the query is read as several dishes ("butter chicken and jeera rice", or two whole dish names in a row). Each is searched for by itself, with a "veg" or "non veg" said about it ("veg biryani and chicken biryani"; on its own, "veg" is a filter for everything). Restaurants selling all of them come first, and the `note` says how the query was read and which part was missing: not sold, unsafe for this user, closed, or outside the filters.

## Failure handling

- Domain rule violations → `DomainError(code)` → REST 4xx JSON / MCP `isError` tool result with `CODE: message`, which the model reads and recovers from.
- Genie tool errors and gate refusals go back to the model as tool results; LLM/network errors end the turn with an error event.
- Conversation state is saved after every turn, including failed and interrupted ones (`runTurn`'s `finally` in `server/agent/genie.ts`): `closeHistory` drops a tool call whose result never arrived and closes the turn with a short assistant note, then the session and gate state are saved. A preview the user already saw survives, so their next "yes" still finds it. Turns on one session are queued (one at a time per server instance), so two messages can't overwrite each other's history. An empty model reply is retried (up to 3 attempts) instead of being stored.
- LLM calls (`server/agent/llm.ts`): at most one minute's worth of calls (`60000 / LLM_MIN_INTERVAL_MS`) start in any 60 seconds, back to back until then (0 = no limit). Spacing every call evenly instead added about 10 s to each order. A 429 (rate limit) or 503 (overloaded) is retried, up to `MAX_ATTEMPTS = 4` attempts, waiting the delay the provider suggests ("retry in 46.88s") or else exponential backoff (2 s, 4 s, 8 s … capped at 60 s), plus 0.5 s. If the provider asks for more than 90 s (a daily quota) the call fails fast with `LlmQuotaError` and the chat shows a clear message; a 429 that outlasts all attempts also becomes `LlmQuotaError`. A one-off failure (any other 5xx, or a dropped connection) gets one retry half a second later; everything else ends the turn with an error. The OpenAI SDK's own retries are off (`maxRetries: 0`), so attempts aren't doubled, and a call with no output for 30 s (`LLM_TIMEOUT_MS`) is stopped.
