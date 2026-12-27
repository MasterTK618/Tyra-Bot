require("dotenv").config();
const {
  Client, GatewayIntentBits, REST, Routes, Events, ActivityType,
  SlashCommandBuilder, PermissionFlagsBits, ChannelType
} = require("discord.js");
const cron = require("node-cron");
const { connectDatabase, store, save, closeDatabase } = require("./database");

for (const key of ["DISCORD_TOKEN", "CLIENT_ID"]) {
  if (!process.env[key]) {
    console.error("Missing environment variable: " + key);
    process.exit(1);
  }
}
const OWNER_USER_ID = (process.env.OWNER_USER_ID || "").trim();
const client = new Client({ intents: [GatewayIntentBits.Guilds] });
const commands = [
  new SlashCommandBuilder().setName("session-log").setDescription("Log activity for attendees.")
    .addStringOption(o => o.setName("attendees").setDescription("Mention users or enter Discord IDs").setRequired(true))
    .addIntegerOption(o => o.setName("minutes").setDescription("Minutes credited to each attendee").setMinValue(1).setMaxValue(1440).setRequired(true))
    .addStringOption(o => o.setName("note").setDescription("Optional note").setMaxLength(500)),
  new SlashCommandBuilder().setName("profile").setDescription("View an activity profile.")
    .addUserOption(o => o.setName("user").setDescription("Member to view")),
  new SlashCommandBuilder().setName("requirements").setDescription("Check your weekly activity requirement."),
  new SlashCommandBuilder().setName("leaderboard").setDescription("View this week's leaderboard."),
  new SlashCommandBuilder().setName("activityreport").setDescription("Show weekly requirement progress."),
  new SlashCommandBuilder().setName("settings").setDescription("Configure Tyra for this server.")
    .addStringOption(o => o.setName("group_id").setDescription("Roblox group ID"))
    .addChannelOption(o => o.setName("log_channel").setDescription("Activity log channel").addChannelTypes(ChannelType.GuildText))
    .addChannelOption(o => o.setName("leaderboard_channel").setDescription("Leaderboard channel").addChannelTypes(ChannelType.GuildText))
    .addRoleOption(o => o.setName("admin_role").setDescription("Tyra admin role"))
    .addIntegerOption(o => o.setName("weekly_minutes").setDescription("Weekly required minutes").setMinValue(0).setMaxValue(10080)),
  new SlashCommandBuilder().setName("excuse").setDescription("Excuse a member for a date range.")
    .addUserOption(o => o.setName("user").setDescription("Member to excuse").setRequired(true))
    .addStringOption(o => o.setName("start_date").setDescription("Start date YYYY-MM-DD").setRequired(true))
    .addStringOption(o => o.setName("end_date").setDescription("End date YYYY-MM-DD").setRequired(true))
    .addStringOption(o => o.setName("reason").setDescription("Reason"))
].map(c => c.toJSON());

function isOwner(userId) {
  return Boolean(OWNER_USER_ID) && userId === OWNER_USER_ID;
}
function canManage(i) {
  return isOwner(i.user.id) || Boolean(i.memberPermissions?.has(PermissionFlagsBits.ManageGuild));
}
function weekStartEastern() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit",
    day: "2-digit", weekday: "short"
  }).formatToParts(now);
  const p = Object.fromEntries(parts.map(x => [x.type, x.value]));
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday);
  const localMidnight = new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day) - ((weekday + 6) % 7)));
  const offsetParts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", timeZoneName: "shortOffset", hour: "2-digit"
  }).formatToParts(localMidnight);
  const zone = offsetParts.find(x => x.type === "timeZoneName")?.value || "GMT-5";
  const match = zone.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
  const offsetMinutes = match ? (match[1] === "+" ? 1 : -1) * (Number(match[2]) * 60 + Number(match[3] || 0)) : -300;
  return new Date(localMidnight.getTime() - offsetMinutes * 60000);
}
function getSettings(guildId) {
  const d = store();
  d.guilds[guildId] ||= {
    group_id: null, log_channel_id: null, leaderboard_channel_id: null,
    admin_role_id: null, weekly_minutes: 60, timezone: "America/New_York"
  };
  return d.guilds[guildId];
}
function weeklyRows(guildId) {
  const since = weekStartEastern().getTime();
  const totals = new Map();
  for (const session of store().sessions) {
    if (session.guildId !== guildId || new Date(session.createdAt).getTime() < since) continue;
    for (const attendee of session.attendees) {
      totals.set(attendee.userId, (totals.get(attendee.userId) || 0) + attendee.minutes);
    }
  }
  return [...totals.entries()].map(([userId, total]) => ({ userId, total }))
    .sort((a, b) => b.total - a.total);
}
function minutesFor(guildId, userId) {
  return weeklyRows(guildId).find(x => x.userId === userId)?.total || 0;
}
async function handle(i) {
  if (!i.guildId) return i.reply({ ephemeral: true, content: "Use Tyra inside a server." });
  const s = getSettings(i.guildId);
  const name = i.commandName;
  const managementCommands = ["session-log", "leaderboard", "activityreport", "settings", "excuse"];
  if (managementCommands.includes(name) && !canManage(i)) {
    return i.reply({ ephemeral: true, content: "You need server Manage Server permission to use this command. Tyra's configured owner can always manage every server." });
  }

  if (name === "settings") {
    const updates = [
      ["group_id", i.options.getString("group_id")],
      ["log_channel_id", i.options.getChannel("log_channel")?.id],
      ["leaderboard_channel_id", i.options.getChannel("leaderboard_channel")?.id],
      ["admin_role_id", i.options.getRole("admin_role")?.id],
      ["weekly_minutes", i.options.getInteger("weekly_minutes")]
    ].filter(([, v]) => v !== null && v !== undefined);
    if (!updates.length) return i.reply({ ephemeral: true, content: "Set at least one option: group ID, log channel, leaderboard channel, admin role, or weekly minutes." });
    for (const [key, value] of updates) s[key] = value;
    await save();
    return i.reply({ ephemeral: true, content: "Tyra settings saved for this server." });
  }

  if (name === "session-log") {
    const ids = [...new Set((i.options.getString("attendees").match(/\d{15,20}/g) || []))];
    if (!ids.length) return i.reply({ ephemeral: true, content: "Add user mentions or Discord IDs in attendees." });
    const mins = i.options.getInteger("minutes");
    const note = i.options.getString("note");
    store().sessions.push({
      id: store().nextSessionId++, guildId: i.guildId, loggedBy: i.user.id,
      minutes: mins, note, createdAt: new Date().toISOString(),
      attendees: ids.map(userId => ({ userId, minutes: mins }))
    });
    await save();
    const channel = s.log_channel_id ? await client.channels.fetch(s.log_channel_id).catch(() => null) : null;
    if (channel?.isTextBased()) await channel.send("**Activity logged**\nAttendees: " + ids.map(id => "<@" + id + ">").join(", ") + "\nMinutes each: " + mins + (note ? "\nNote: " + note : ""));
    return i.reply({ ephemeral: true, content: "Saved " + mins + " minutes for " + ids.length + " attendee(s)." });
  }

  if (name === "profile" || name === "requirements") {
    const user = name === "profile" ? (i.options.getUser("user") || i.user) : i.user;
    const mins = minutesFor(i.guildId, user.id);
    const link = store().links[i.guildId + ":" + user.id];
    let out = "**Member:** <@" + user.id + ">\n**Roblox:** " + (link?.roblox_username || "Not linked") +
      "\n**This week:** " + mins + " / " + Number(s.weekly_minutes ?? 60) + " minutes\n**Requirement:** " +
      (mins >= Number(s.weekly_minutes ?? 60) ? "🟢 Complete" : "🔴 In progress");
    if (link?.roblox_user_id) out += "\n**Roblox profile:** https://www.roblox.com/users/" + link.roblox_user_id + "/profile";
    return i.reply({ content: out, ephemeral: name === "requirements" });
  }

  if (name === "leaderboard" || name === "activityreport") {
    const rows = weeklyRows(i.guildId).slice(0, name === "leaderboard" ? 10 : undefined);
    if (!rows.length) return i.reply({ content: "No activity has been logged this week yet." });
    const required = Number(s.weekly_minutes ?? 60);
    const body = rows.map((r, n) => (name === "leaderboard" ? (n + 1) + ". " : (r.total >= required ? "🟢 " : "🔴 ")) +
      "<@" + r.userId + "> — " + r.total + " min" + (name === "activityreport" ? " / " + required + " min" : "")).join("\n");
    return i.reply({ content: (name === "leaderboard" ? "**Tyra Weekly Leaderboard**\n" : "**Weekly Activity Report**\n") + body });
  }

  if (name === "excuse") {
    const user = i.options.getUser("user"), start = i.options.getString("start_date"), end = i.options.getString("end_date");
    const reason = i.options.getString("reason");
    const valid = v => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
    if (!valid(start) || !valid(end) || start > end) return i.reply({ ephemeral: true, content: "Use valid YYYY-MM-DD dates; end date must not precede start date." });
    store().excuses.push({ guildId: i.guildId, userId: user.id, start, end, reason, createdBy: i.user.id, createdAt: new Date().toISOString() });
    await save();
    return i.reply({ ephemeral: true, content: "Excused <@" + user.id + "> from " + start + " through " + end + "." });
  }
}
async function postLeaderboards() {
  for (const [guildId, settings] of Object.entries(store().guilds)) {
    if (!settings.leaderboard_channel_id) continue;
    try {
      const rows = weeklyRows(guildId).slice(0, 10);
      const channel = await client.channels.fetch(settings.leaderboard_channel_id);
      if (channel?.isTextBased()) await channel.send("**Tyra Weekly Leaderboard**\n" + (rows.length ? rows.map((r,n) => (n+1) + ". <@" + r.userId + "> — " + r.total + " min").join("\n") : "No activity logged."));
    } catch (e) { console.error("Leaderboard post failed for " + guildId, e); }
  }
}
client.once(Events.ClientReady, ready => {
  console.log("Tyra online as " + ready.user.tag);
  ready.user.setActivity("Roblox activity", { type: ActivityType.Watching });
});
client.on(Events.InteractionCreate, async i => {
  if (!i.isChatInputCommand()) return;
  try { await handle(i); }
  catch (e) {
    console.error("Command error:", e);
    const p = { ephemeral: true, content: "Tyra encountered an error. Check the host logs." };
    if (i.replied || i.deferred) await i.followUp(p).catch(() => {});
    else await i.reply(p).catch(() => {});
  }
});
async function start() {
  await connectDatabase();
  console.log("PostgreSQL storage is ready.");
  const rest = new REST({ version: "10" }).setToken(process.env.DISCORD_TOKEN);
  await rest.put(Routes.applicationCommands(process.env.CLIENT_ID), { body: commands });
  console.log("Registered " + commands.length + " slash commands.");
  if (!OWNER_USER_ID) console.warn("OWNER_USER_ID is not set; only members with Manage Server can use management commands.");
  cron.schedule("0 0 * * 1", postLeaderboards, { timezone: "America/New_York" });
  await client.login(process.env.DISCORD_TOKEN);
}
start().catch(e => { console.error("Tyra startup failed:", e); process.exit(1); });
process.on("unhandledRejection", e => console.error("Unhandled rejection:", e));
process.on("SIGINT", async () => { await closeDatabase().catch(() => {}); process.exit(0); });
process.on("SIGTERM", async () => { await closeDatabase().catch(() => {}); process.exit(0); });
