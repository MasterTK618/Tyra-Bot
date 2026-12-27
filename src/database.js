const fs = require("node:fs");
const path = require("node:path");
const { Pool } = require("pg");

const DATA_DIR = path.join(__dirname, "..", "data");
const DATA_FILE = path.join(DATA_DIR, "tyra-data.json");
const emptyData = () => ({ guilds: {}, sessions: [], adjustments: [], links: {}, excuses: [], message_counts: {}, nextSessionId: 1 });
let data;
let pool;

async function connectDatabase() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("Missing environment variable: DATABASE_URL. Set it to the full Supabase PostgreSQL connection string.");
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(connectionString);
  } catch {
    throw new Error("DATABASE_URL is not a valid PostgreSQL connection URI.");
  }
  if (!["postgres:", "postgresql:"].includes(parsedUrl.protocol)) {
    throw new Error("DATABASE_URL must start with postgres:// or postgresql://.");
  }

  pool = new Pool({
    connectionString,
    // Keep PostgreSQL traffic encrypted. Some shared hosts present a
    // self-signed/intercepting certificate chain, so certificate identity
    // verification is disabled here to allow the Supabase pooler connection.
    // Prefer installing the provider CA and setting rejectUnauthorized:true
    // if the host makes its trusted CA bundle available.
    ssl: { rejectUnauthorized: false },
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 15000
  });

  await pool.query(`
    CREATE TABLE IF NOT EXISTS tyra_state (
      id SMALLINT PRIMARY KEY CHECK (id = 1),
      data JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const result = await pool.query("SELECT data FROM tyra_state WHERE id = 1");
  if (result.rows.length) {
    data = result.rows[0].data;
  } else {
    data = emptyData();
    // Import the old local JSON store once, if it exists.
    if (fs.existsSync(DATA_FILE)) {
      try {
        const legacy = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
        data = { ...emptyData(), ...legacy };
        console.log("Imported existing local Tyra JSON data into PostgreSQL.");
      } catch (error) {
        console.warn("Could not import legacy JSON data:", error.message);
      }
    }
    await save();
  }

  data.guilds ||= {};
  data.sessions ||= [];
  data.adjustments ||= [];
  data.links ||= {};
  data.excuses ||= [];
  data.message_counts ||= {};
  data.nextSessionId ||= 1;

  await pool.query("SELECT 1");
  console.log("PostgreSQL connection verified.");
  return data;
}

async function save() {
  if (!data || !pool) throw new Error("Tyra database is not initialized.");
  await pool.query(
    `INSERT INTO tyra_state (id, data, updated_at)
     VALUES (1, $1::jsonb, NOW())
     ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`,
    [JSON.stringify(data)]
  );
}

function store() {
  if (!data) throw new Error("Tyra database is not initialized.");
  return data;
}

async function closeDatabase() {
  if (pool) await pool.end();
}

module.exports = { connectDatabase, store, save, closeDatabase };
