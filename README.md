# Tyra

Discord activity tracking bot. Each Discord server has its own settings and records, stored locally in `data/tyra-data.json`. No external SQL database is required.

## Environment variables

Required:
- `DISCORD_TOKEN` — Discord bot token
- `CLIENT_ID` — Discord application ID

No MySQL variables are used.

## Run

- Node.js 20+
- Install: `npm install`
- Start: `npm start`

The bot creates `data/tyra-data.json` automatically. Keep the `data` directory on persistent storage and back it up. If your host wipes files during redeploys or restarts, activity records and settings can be lost. Do not commit real bot tokens or private credentials to GitHub.

## Commands

- `/session-log` — log minutes for attendees
- `/profile` — view a member's activity profile
- `/requirements` — view your weekly progress
- `/leaderboard` — view this week's leaderboard
- `/activityreport` — view weekly progress
- `/settings` — configure this Discord server
- `/excuse` — excuse a member for a date range

Weekly activity is calculated from Monday midnight in America/New_York. The leaderboard is scheduled to post every Monday at midnight Eastern.
