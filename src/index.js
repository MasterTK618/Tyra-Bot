require("dotenv").config();
const {
  Client, GatewayIntentBits, REST, Routes, Events, ActivityType,
  SlashCommandBuilder, PermissionFlagsBits, ChannelType
} = require("discord.js");
const cron = require("node-cron");
const { connectDatabase, db } = require("./database");

for (const key of ["DISCORD_TOKEN", "CLIENT_ID", "MYSQL_HOST", "MYSQL_USER", "MYSQL_DATABASE"]) {
  if (!process.env[key]) {
    console.error("Missing environment variable: " + key);
    process.exit(1);
  }
}
const client = new Client({ intents: [GatewayIntentBits.Guilds] });
const commands = [
  new SlashCommandBuilder().setName("session-log").setDescription("Log activity for attendees.")
    .addStringOption(o => o.setName("attendees").setDescription("Mention users or enter Discord IDs").setRequired(true))
    .addIntegerOption(o => o.setName("minutes").setDescription("Minutes credited to each attendee").setMinValue(1).setMaxValue(1440).setRequired(true))
    .addStringOption(o => o.setName("note").setDescription("Optional note").setMaxLength(500)),
  new SlashCommandBuilder().setName("profile").setDescription("View an activity profile.")
    .addUserOption(o => o.setName("user").setDescription("Member to view")),
  new SlashCommandBuilder().setName("requirements").setDescription("Check your weekly activity requirement."),
  new SlashCommandBuilder().setName("leaderboard").setDescription("View this week's leaderboard.")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder().setName("activityreport").setDescription("Show weekly requirement progress.")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder().setName("settings").setDescription("Configure Tyra for this server.")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption(o => o.setName("group_id").setDescription("Roblox group ID"))
    .addChannelOption(o => o.setName("log_channel").setDescription("Activity log channel").addChannelTypes(ChannelType.GuildText))
    .addChannelOption(o => o.setName("leaderboard_channel").setDescription("Leaderboard channel").addChannelTypes(ChannelType.GuildText))
    .addRoleOption(o => o.setName("admin_role").setDescription("Tyra admin role"))
    .addIntegerOption(o => o.setName("weekly_minutes").setDescription("Weekly required minutes").setMinValue(0).setMaxValue(10080)),
  new SlashCommandBuilder().setName("excuse").setDescription("Excuse a member for a date range.")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addUserOption(o => o.setName("user").setDescription("Member to excuse").setRequired(true))
    .addStringOption(o => o.setName("start_date").setDescription("Start date YYYY-MM-DD").setRequired(true))
    .addStringOption(o => o.setName("end_date").setDescription("End date YYYY-MM-DD").setRequired(true))
    .addStringOption(o => o.setName("reason").setDescription("Reason"))
].map(c => c.toJSON());

function weekStartUtc() {
  const now = new Date();
  const offset = (now.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - offset));
}
async function settings(guildId) {
  await db().execute("INSERT IGNORE INTO guild_settings (guild_id) VALUES (?)", [guildId]);
  const [rows] = await db().execute("SELECT * FROM guild_settings WHERE guild_id=?", [guildId]);
  return rows[0];
}
async function minutesFor(guildId, userId) {
  const [rows] = await db().execute(
    "SELECT COALESCE(SUM(minutes),0) total FROM session_attendees WHERE guild_id=? AND discord_user_id=? AND created_at>=?",
    [guildId, userId, weekStartUtc()]
  );
  return Number(rows[0].total || 0);
}
async function handle(i) {
  if (!i.guildId) return i.reply({ ephemeral: true, content: "Use Tyra inside a server." });
  const s = await settings(i.guildId);
  const name = i.commandName;

  if (name === "settings") {
    const updates = [
      ["group_id", i.options.getString("group_id")],
      ["log_channel_id", i.options.getChannel("log_channel")?.id],
      ["leaderboard_channel_id", i.options.getChannel("leaderboard_channel")?.id],
      ["admin_role_id", i.options.getRole("admin_role")?.id],
      ["weekly_minutes", i.options.getInteger("weekly_minutes")]
    ].filter(([, v]) => v !== null && v !== undefined);
    if (!updates.length) return i.reply({ ephemeral: true, content: "Set at least one option: group ID, log channel, leaderboard channel, admin role, or weekly minutes." });
    for (const [key, value] of updates) await db().execute("UPDATE guild_settings SET " + key + "=? WHERE guild_id=?", [value, i.guildId]);
    return i.reply({ ephemeral: true, content: "Tyra settings saved for this server." });
  }

  if (name === "session-log") {
    const ids = [...new Set((i.options.getString("attendees").match(/\d{15,20}/g) || []))];
    if (!ids.length) return i.reply({ ephemeral: true, content: "Add user mentions or Discord IDs in attendees." });
    const mins = i.options.getInteger("minutes");
    const note = i.options.getString("note");
    const [insert] = await db().execute("INSERT INTO activity_sessions (guild_id, logged_by, minutes, note) VALUES (?,?,?,?)", [i.guildId, i.user.id, mins, note]);
    for (const id of ids) await db().execute("INSERT INTO session_attendees (guild_id, session_id, discord_user_id, minutes) VALUES (?,?,?,?)", [i.guildId, insert.insertId, id, mins]);
    const channel = s.log_channel_id ? await client.channels.fetch(s.log_channel_id).catch(() => null) : null;
    if (channel?.isTextBased()) await channel.send("**Activity logged**\nAttendees: " + ids.map(id => "<@" + id + ">").join(", ") + "\nMinutes each: " + mins + (note ? "\nNote: " + note : ""));
    return i.reply({ ephemeral: true, content: "Saved " + mins + " minutes for " + ids.length + " attendee(s)." });
  }

  if (name === "profile" || name === "requirements") {
    const user = name === "profile" ? (i.options.getUser("user") || i.user) : i.user;
    const mins = await minutesFor(i.guildId, user.id);
    const [links] = await db().execute("SELECT roblox_user_id, roblox_username FROM roblox_links WHERE guild_id=? AND discord_user_id=?", [i.guildId, user.id]);
    const link = links[0];
    let out = "**Member:** <@" + user.id + ">\n**Roblox:** " + (link?.roblox_username || "Not linked") +
      "\n**This week:** " + mins + " / " + Number(s.weekly_minutes || 60) + " minutes\n**Requirement:** " +
      (mins >= Number(s.weekly_minutes || 60) ? "🟢 Complete" : "🔴 In progress");
    if (link?.roblox_user_id) out += "\n**Roblox profile:** https://www.roblox.com/users/" + link.roblox_user_id + "/profile";
    return i.reply({ content: out, ephemeral: name === "requirements" });
  }

  if (name === "leaderboard" || name === "activityreport") {
    const [rows] = await db().execute(
      "SELECT discord_user_id, SUM(minutes) total FROM session_attendees WHERE guild_id=? AND created_at>=? GROUP BY discord_user_id ORDER BY total DESC" + (name === "leaderboard" ? " LIMIT 10" : ""),
      [i.guildId, weekStartUtc()]
    );
    if (!rows.length) return i.reply({ content: "No activity has been logged this week yet." });
    const required = Number(s.weekly_minutes || 60);
    const body = rows.map((r, n) => (name === "leaderboard" ? (n + 1) + ". " : (Number(r.total) >= required ? "🟢 " : "🔴 ")) +
      "<@" + r.discord_user_id + "> — " + r.total + " min" + (name === "activityreport" ? " / " + required + " min" : "")).join("\n");
    return i.reply({ content: (name === "leaderboard" ? "**Tyra Weekly Leaderboard**\n" : "**Weekly Activity Report**\n") + body });
  }

  if (name === "excuse") {
    const user = i.options.getUser("user"), start = i.options.getString("start_date"), end = i.options.getString("end_date");
    const reason = i.options.getString("reason");
    const valid = v => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
    if (!valid(start) || !valid(end) || start > end) return i.reply({ ephemeral: true, content: "Use valid YYYY-MM-DD dates; end date must not precede start date." });
    await db().execute("INSERT INTO excuses (guild_id, discord_user_id, start_date, end_date, reason, created_by) VALUES (?,?,?,?,?,?)", [i.guildId, user.id, start, end, reason, i.user.id]);
    return i.reply({ ephemeral: true, content: "Excused <@" + user.id + "> from " + start + " through " + end + "." });
  }
}
async function postLeaderboards() {
  const [guilds] = await db().execute("SELECT guild_id, leaderboard_channel_id FROM guild_settings WHERE leaderboard_channel_id IS NOT NULL");
  for (const g of guilds) {
    try {
      const [rows] = await db().execute("SELECT discord_user_id, SUM(minutes) total FROM session_attendees WHERE guild_id=? AND created_at>=? GROUP BY discord_user_id ORDER BY total DESC LIMIT 10", [g.guild_id, weekStartUtc()]);
      const channel = await client.channels.fetch(g.leaderboard_channel_id);
      if (channel?.isTextBased()) await channel.send("**Tyra Weekly Leaderboard**\n" + (rows.length ? rows.map((r,n) => (n+1) + ". <@" + r.discord_user_id + "> — " + r.total + " min").join("\n") : "No activity logged."));
    } catch (e) { console.error("Leaderboard post failed for " + g.guild_id, e); }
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
  console.log("MySQL connected; tables initialized.");
  const rest = new REST({ version: "10" }).setToken(process.env.DISCORD_TOKEN);
  await rest.put(Routes.applicationCommands(process.env.CLIENT_ID), { body: commands });
  console.log("Registered " + commands.length + " slash commands.");
  cron.schedule("0 0 * * 1", postLeaderboards, { timezone: "America/New_York" });
  await client.login(process.env.DISCORD_TOKEN);
}
start().catch(e => { console.error("Tyra startup failed:", e); process.exit(1); });
process.on("unhandledRejection", e => console.error("Unhandled rejection:", e));
