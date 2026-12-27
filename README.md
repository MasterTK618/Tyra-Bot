# Tyra

Discord activity tracking bot. Persistent data is stored in Neon PostgreSQL. Each Discord server's settings and activity are isolated by Discord guild ID.

## Environment variables

Required in your hosting panel:
- `DISCORD_TOKEN` — Discord bot token
- `CLIENT_ID` — Discord application ID
- `DATABASE_URL (or `MYSQL_HOST` if your hosting panel requires that variable name)` — Neon PostgreSQL connection string (use the connection string from the Neon dashboard; keep it secret)

Neon connection strings should use TLS. Do not commit `.env`, `.env.local`, or credentials to GitHub.

## Run

- Node.js 20+
- Install: `npm install`
- Validate: `npm run build`
- Start: `npm start`

On startup, Tyra creates its `tyra_state` table automatically and verifies the database connection. If a previous `data/tyra-data.json` file exists and the Neon table is empty, Tyra imports that file once.

## Commands

- `/session-log` — log minutes for attendees
- `/profile` — view a member's activity profile
- `/requirements` — view your weekly progress
- `/leaderboard` — view this week's leaderboard
- `/activityreport` — view weekly progress
- `/settings` — configure this Discord server
- `/excuse` — excuse a member for a date range

Weekly activity is calculated from Monday midnight in America/New_York. The leaderboard is scheduled to post every Monday at midnight Eastern.
