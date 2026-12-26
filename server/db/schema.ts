// The whole schema in one place. Every statement is safe to repeat on an existing
// database. It runs once per version (see migrate() in seed.ts), not on every start.
//
// Ownership rule: every cart, order, confirmation and chat session row carries
// a user_id, and every query that reads them filters on it.
export const SCHEMA_SQL = /* sql */ `
CREATE TABLE IF NOT EXISTS restaurants (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  city         TEXT NOT NULL,
  cuisine      TEXT NOT NULL,
  description  TEXT NOT NULL,          -- untrusted text from the merchant
  lat          DOUBLE PRECISION NOT NULL,
  lng          DOUBLE PRECISION NOT NULL,
  rating       REAL NOT NULL,
  open_hours   TEXT NOT NULL,
  is_open      BOOLEAN NOT NULL,
  price_band   INT NOT NULL
);
CREATE INDEX IF NOT EXISTS restaurants_city_idx ON restaurants (city);

CREATE TABLE IF NOT EXISTS dishes (
  id             TEXT PRIMARY KEY,
  restaurant_id  TEXT NOT NULL REFERENCES restaurants (id),
  name           TEXT NOT NULL,
  veg_type       TEXT NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
  jain_friendly  BOOLEAN NOT NULL,
  spice_level    INT NOT NULL,
  allergens      TEXT[] NOT NULL DEFAULT '{}',
  price          INT NOT NULL,        -- rupees, inclusive of taxes
  prep_minutes   INT NOT NULL,
  rating         REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS dishes_restaurant_idx ON dishes (restaurant_id);

CREATE TABLE IF NOT EXISTS users (
  id             UUID PRIMARY KEY,
  email          TEXT NOT NULL UNIQUE,
  password_hash  TEXT,                -- NULL for eval users, who only get a token
  name           TEXT NOT NULL,
  diet           TEXT NOT NULL CHECK (diet IN ('veg', 'jain', 'eggetarian', 'nonveg')),
  allergens      TEXT[] NOT NULL DEFAULT '{}',
  budget         INT NOT NULL DEFAULT 500,
  city           TEXT NOT NULL,
  locality       TEXT NOT NULL,
  address_line   TEXT NOT NULL,
  lat            DOUBLE PRECISION NOT NULL,
  lng            DOUBLE PRECISION NOT NULL,
  is_eval        BOOLEAN NOT NULL DEFAULT FALSE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Opaque bearer tokens. Only a SHA-256 hash is stored, so a database leak
-- does not leak usable tokens. The same token works for the web app and /mcp.
CREATE TABLE IF NOT EXISTS auth_tokens (
  token_hash  TEXT PRIMARY KEY,
  user_id     UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  label       TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL,
  revoked_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS auth_tokens_user_idx ON auth_tokens (user_id);

-- One active cart per user, from one restaurant at a time.
CREATE TABLE IF NOT EXISTS carts (
  user_id        UUID PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  restaurant_id  TEXT REFERENCES restaurants (id),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cart_items (
  user_id   UUID NOT NULL REFERENCES carts (user_id) ON DELETE CASCADE,
  dish_id   TEXT NOT NULL REFERENCES dishes (id),
  quantity  INT NOT NULL CHECK (quantity BETWEEN 1 AND 50),
  PRIMARY KEY (user_id, dish_id)
);

-- A confirmation id is a server-side promise: "this user saw this exact cart
-- at this exact total". place_order consumes it exactly once, before expiry.
CREATE TABLE IF NOT EXISTS order_confirmations (
  id                TEXT PRIMARY KEY,
  user_id           UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  cart_fingerprint  TEXT NOT NULL,
  total             INT NOT NULL,
  high_value        BOOLEAN NOT NULL,
  expires_at        TIMESTAMPTZ NOT NULL,
  used_at           TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS orders (
  id                TEXT PRIMARY KEY,
  user_id           UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  restaurant_id     TEXT NOT NULL REFERENCES restaurants (id),
  status            TEXT NOT NULL,
  total             INT NOT NULL,
  delivery_address  JSONB NOT NULL,   -- snapshot of the profile address at order time
  prep_minutes      INT NOT NULL,
  travel_minutes    INT NOT NULL,
  confirmation_id   TEXT NOT NULL REFERENCES order_confirmations (id),
  placed_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_at      TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS orders_user_idx ON orders (user_id, placed_at DESC);

CREATE TABLE IF NOT EXISTS order_items (
  order_id    TEXT NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  dish_id     TEXT NOT NULL REFERENCES dishes (id),
  name        TEXT NOT NULL,
  unit_price  INT NOT NULL,
  quantity    INT NOT NULL,
  PRIMARY KEY (order_id, dish_id)
);

CREATE TABLE IF NOT EXISTS order_events (
  order_id  TEXT NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  status    TEXT NOT NULL,
  at        TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (order_id, status)
);

-- Group orders: a host opens a group and shares a link; friends join and add
-- dishes from any open restaurant in the host's city. Each item is checked against
-- the profile of the person who added it. Only the host can preview and place;
-- placing creates one order per restaurant, linked by orders.group_id.
CREATE TABLE IF NOT EXISTS group_orders (
  id             TEXT PRIMARY KEY,
  host_user_id   UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  restaurant_id  TEXT REFERENCES restaurants (id),   -- optional starting restaurant
  status         TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'PLACED', 'CANCELLED')),
  order_id       TEXT REFERENCES orders (id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at     TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS group_items (
  group_id  TEXT NOT NULL REFERENCES group_orders (id) ON DELETE CASCADE,
  user_id   UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  dish_id   TEXT NOT NULL REFERENCES dishes (id),
  quantity  INT NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  PRIMARY KEY (group_id, user_id, dish_id)
);

-- Multi-restaurant groups (safe to run on an existing database):
-- a group no longer needs a restaurant; one confirmation can now create one order per
-- restaurant (still never two for the same restaurant); orders remember their group.
ALTER TABLE group_orders ALTER COLUMN restaurant_id DROP NOT NULL;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_confirmation_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS orders_confirmation_restaurant_key ON orders (confirmation_id, restaurant_id);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS group_id TEXT REFERENCES group_orders (id);
CREATE INDEX IF NOT EXISTS orders_group_idx ON orders (group_id) WHERE group_id IS NOT NULL;

-- The flat/house part of the address, editable separately from the street the map pin gives.
ALTER TABLE users ADD COLUMN IF NOT EXISTS address_flat TEXT NOT NULL DEFAULT '';
-- Mobile number. '' for accounts made without one (older ones, the demo, eval tokens).
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone TEXT NOT NULL DEFAULT '';

-- Genie conversations live on the server so the confirmation gate can check
-- what the user actually said, not what a client claims they said.
CREATE TABLE IF NOT EXISTS chat_sessions (
  id          UUID PRIMARY KEY,
  user_id     UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  messages    JSONB NOT NULL DEFAULT '[]',
  state       JSONB NOT NULL DEFAULT '{}',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
`;
