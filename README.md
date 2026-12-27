# Tyra — Roblox Activity Bot

Multi-server Discord activity bot. Settings and activity records are scoped to each Discord server ID. There is no base guild.

## Hosting

Use Node.js 20 or newer. Install command: `npm install`. Start command: `npm start`.

Set these environment variables in your host dashboard (never commit secrets):
- `DISCORD_TOKEN` — Discord bot token
- `CLIENT_ID` — Discord application ID
- `MYSQL_HOST` — MySQL host
- `MYSQL_PORT` — optional, defaults to 3306
- `MYSQL_USER` — MySQL username
- `MYSQL_PASSWORD` — MySQL password
- `MYSQL_DATABASE` — database name

Tyra creates its tables on first startup.

## Discord setup

Create an application and Bot user in the Discord Developer Portal. Invite with `bot` and `applications.commands` scopes. Grant View Channels, Send Messages, and Embed Links.

## Commands

- `/session-log` — credit minutes to multiple mentioned attendees.
- `/profile` — view weekly activity and linked Roblox details.
- `/requirements` — check weekly minutes.
- `/leaderboard` — top 10 (Manage Server).
- `/activityreport` — requirement progress (Manage Server).
- `/settings` — configure group ID, log channel, leaderboard channel, admin role, and weekly minutes (Manage Server).
- `/excuse` — excuse a member for a date range (Manage Server).

Weekly leaderboard posts are scheduled for Monday at midnight in `America/New_York`.

## Still to add

This starter logs activity through `/session-log`. Automatic Roblox in-game playtime collection and Bloxlink account synchronization are not connected yet. The profile command is prepared to read server-scoped records from `roblox_links`.
