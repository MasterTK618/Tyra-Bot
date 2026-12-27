require("dotenv").config();
const {
  Client, GatewayIntentBits, REST, Routes, Events, ActivityType,
  SlashCommandBuilder, PermissionFlagsBits, ChannelType, EmbedBuilder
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
const TYRA_COLOR = 0x2878D0;
const TYRA_DARK_BLUE = 0x174A7E;
function makeEmbed(title, description) {
  return new EmbedBuilder()
    .setColor(TYRA_COLOR)
    .setTitle(title)
    .setDescription(description)
    .setFooter({ text: "TYRA  •  Activity Management" })
    .setTimestamp();
}
async function getRobloxAvatar(userId) {
  if (!userId) return null;
  try {
    const response = await fetch("https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=" + encodeURIComponent(userId) + "&size=150x150&format=Png&isCircular=true");
    if (!response.ok) return null;
    const data = await response.json();
    return data.data?.[0]?.imageUrl || null;
  } catch (error) {
    console.warn("Could not load Roblox avatar for " + userId + ":", error.message);
    return null;
  }
}
async function replyEmbed(i, title, description, ephemeral = false, robloxUserId = null) {
  const embed = makeEmbed(title, description);
  const avatar = await getRobloxAvatar(robloxUserId);
  if (avatar) embed.setThumbnail(avatar);
  return i.reply({ embeds: [embed], ephemeral });
}
const commands = [
  new SlashCommandBuilder().setName("session-log").setDescription("Log a shift or training session for a member.")
    .addStringOption(o => o.setName("type").setDescription("Session type").setRequired(true).addChoices({name:"Shift",value:"shift"},{name:"Training",value:"training"}))
    .addUserOption(o => o.setName("user").setDescription("Member who completed the session").setRequired(true))
    .addIntegerOption(o => o.setName("minutes").setDescription("Minutes to credit (optional)").setMinValue(0).setMaxValue(1440))
    .addStringOption(o => o.setName("note").setDescription("Optional note").setMaxLength(500)),
  new SlashCommandBuilder().setName("activity-adjust").setDescription("Add, subtract, or set a member's activity.")
    .addUserOption(o => o.setName("user").setDescription("Member to adjust").setRequired(true))
    .addStringOption(o => o.setName("action").setDescription("Adjustment action").setRequired(true).addChoices({name:"Add",value:"add"},{name:"Subtract",value:"subtract"},{name:"Set",value:"set"}))
    .addStringOption(o => o.setName("type").setDescription("Minutes or sessions").setRequired(true).addChoices({name:"Minutes",value:"minutes"},{name:"Sessions",value:"sessions"}))
    .addIntegerOption(o => o.setName("amount").setDescription("Number of minutes or sessions").setMinValue(0).setMaxValue(100000).setRequired(true))
    .addStringOption(o => o.setName("reason").setDescription("Reason").setMaxLength(300)),
  new SlashCommandBuilder().setName("profile").setDescription("View an activity profile.")
    .addUserOption(o => o.setName("user").setDescription("Member to view")),
  new SlashCommandBuilder().setName("requirements").setDescription("Check your weekly activity requirement."),
  new SlashCommandBuilder().setName("leaderboard").setDescription("View this week's leaderboard."),
  new SlashCommandBuilder().setName("activityreport").setDescription("Show weekly requirement progress."),
  new SlashCommandBuilder().setName("settings").setDescription("Configure Tyra for this server.")
    .addStringOption(o => o.setName("group_id").setDescription("Roblox group ID"))
    .addStringOption(o => o.setName("place_id").setDescription("The one Roblox game Place ID for this Discord server"))
    .addChannelOption(o => o.setName("log_channel").setDescription("Choose an existing activity log channel").addChannelTypes(ChannelType.GuildText))
    .addBooleanOption(o => o.setName("create_log_channel").setDescription("Create a private #tyra-logs channel"))
    .addChannelOption(o => o.setName("leaderboard_channel").setDescription("Leaderboard channel").addChannelTypes(ChannelType.GuildText))
    .addRoleOption(o => o.setName("admin_role").setDescription("Tyra admin role"))
    .addRoleOption(o => o.setName("session_log_role").setDescription("Role allowed to use /session-log"))
    .addRoleOption(o => o.setName("activity_adjust_role").setDescription("Role allowed to use /activity-adjust"))
    .addRoleOption(o => o.setName("profile_role").setDescription("Role allowed to use /profile"))
    .addRoleOption(o => o.setName("requirements_role").setDescription("Role allowed to use /requirements"))
    .addRoleOption(o => o.setName("leaderboard_role").setDescription("Role allowed to use /leaderboard"))
    .addRoleOption(o => o.setName("activityreport_role").setDescription("Role allowed to use /activityreport"))
    .addRoleOption(o => o.setName("excuse_role").setDescription("Role allowed to use /excuse"))
    .addBooleanOption(o => o.setName("clear_command_roles").setDescription("Remove all configured command role restrictions"))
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
  return isOwner(i.user.id) || Boolean(i.memberPermissions?.has(PermissionFlagsBits.Administrator) || i.memberPermissions?.has(PermissionFlagsBits.ManageGuild));
}
function canUseCommand(i, settings) {
  if (canManage(i)) return true;
  const allowedRoleId = settings.command_roles?.[i.commandName];
  if (allowedRoleId) return Boolean(i.member?.roles?.cache?.has(allowedRoleId));
  const adminOnlyByDefault = ["session-log", "activity-adjust", "leaderboard", "activityreport", "excuse", "settings"];
  return !adminOnlyByDefault.includes(i.commandName);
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
    group_id: null, place_id: null, log_channel_id: null, leaderboard_channel_id: null,
    admin_role_id: null, command_roles: {}, weekly_minutes: 60, timezone: "America/New_York"
  };
  return d.guilds[guildId];
}
function activityEvents(guildId,userId,since=null){
  const events=[];
  for(const x of store().sessions||[]){
    if(x.guildId!==guildId)continue;const at=new Date(x.createdAt||0).getTime();if(since!==null&&at<since)continue;
    for(const v of x.attendees||[])if(v.userId===userId)events.push({at,minutes:Number(v.minutes||0),sessions:Number(v.sessions??1)});
  }
  for(const x of store().adjustments||[]){if(x.guildId!==guildId||x.userId!==userId)continue;const at=new Date(x.createdAt||0).getTime();if(since!==null&&at<since)continue;events.push({at,adjustment:x});}
  return events.sort((x,y)=>x.at-y.at);
}
function statsFor(guildId,userId,since=null){
  let minutes=0,sessions=0;
  for(const e of activityEvents(guildId,userId,since)){
    if(e.adjustment){const a=e.adjustment;let v=a.metric==="minutes"?minutes:sessions;v=a.action==="set"?a.amount:a.action==="subtract"?Math.max(0,v-a.amount):v+a.amount;if(a.metric==="minutes")minutes=v;else sessions=v;}
    else{minutes+=e.minutes;sessions+=e.sessions;}
  }
  return {minutes,sessions};
}
function weeklyRows(guildId){
  const since=weekStartEastern().getTime(),ids=new Set();
  for(const x of store().sessions||[])if(x.guildId===guildId)for(const v of x.attendees||[])ids.add(v.userId);
  for(const x of store().adjustments||[])if(x.guildId===guildId)ids.add(x.userId);
  return [...ids].map(userId=>({userId,...statsFor(guildId,userId,since)})).sort((a,b)=>b.minutes-a.minutes||b.sessions-a.sessions);
}
function minutesFor(guildId,userId){return statsFor(guildId,userId,weekStartEastern().getTime()).minutes;}

async function handle(i) {
  if (!i.guildId) return replyEmbed(i, "Server Only", "Use Tyra inside a server.", true);
  const s = getSettings(i.guildId);
  const name = i.commandName;
  if (!canUseCommand(i, s)) {
    const configuredRole = s.command_roles?.[name];
    const detail = configuredRole
      ? "You need the configured role <@&" + configuredRole + "> or Administrator / Manage Server permission."
      : "This command is restricted by default. An administrator can assign an allowed role in /settings.";
    return replyEmbed(i, "Permission Required", detail, true);
  }

  if (name === "settings") {
    const createLog = i.options.getBoolean("create_log_channel") === true;
    if (createLog) {
      if (!i.guild.members.me?.permissions.has(PermissionFlagsBits.ManageChannels)) {
        return replyEmbed(i, "Missing Bot Permission", "Tyra needs **Manage Channels** permission to create the log channel. Ask a server owner or administrator to grant it to Tyra, then try again.", true);
      }
      const existing = i.guild.channels.cache.find(ch => ch.type === ChannelType.GuildText && ch.name === "tyra-logs");
      if (existing) {
        s.log_channel_id = existing.id;
        await save();
        return replyEmbed(i, "Log Channel Connected", "Using the existing <#" + existing.id + "> channel.", true);
      }
      const overwrites = [
        { id: i.guild.id, deny: [PermissionFlagsBits.ViewChannel] },
        { id: client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.ReadMessageHistory] }
      ];
      if (s.admin_role_id) overwrites.push({ id: s.admin_role_id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] });
      const created = await i.guild.channels.create({
        name: "tyra-logs",
        type: ChannelType.GuildText,
        topic: "Private activity logs from Tyra.",
        permissionOverwrites: overwrites,
        reason: "Create Tyra activity log channel"
      });
      s.log_channel_id = created.id;
      await save();
      return replyEmbed(i, "Log Channel Created", "Created <#" + created.id + "> and saved it as this server's activity log channel. Server administrators can access it; add a staff role in Tyra settings if other staff need access.", true);
    }
    const updates = [
      ["group_id", i.options.getString("group_id")],
      ["place_id", i.options.getString("place_id")],
      ["log_channel_id", i.options.getChannel("log_channel")?.id],
      ["leaderboard_channel_id", i.options.getChannel("leaderboard_channel")?.id],
      ["admin_role_id", i.options.getRole("admin_role")?.id],
      ["weekly_minutes", i.options.getInteger("weekly_minutes")]
    ].filter(([, v]) => v !== null && v !== undefined);
    const roleOptions = [
      ["session-log", "session_log_role"], ["activity-adjust", "activity_adjust_role"],
      ["profile", "profile_role"], ["requirements", "requirements_role"],
      ["leaderboard", "leaderboard_role"], ["activityreport", "activityreport_role"],
      ["excuse", "excuse_role"]
    ];
    const roleUpdates = roleOptions.map(([command, option]) => [command, i.options.getRole(option)?.id])
      .filter(([, roleId]) => roleId);
    const clearCommandRoles = i.options.getBoolean("clear_command_roles") === true;
    if (!updates.length && !roleUpdates.length && !clearCommandRoles) return replyEmbed(i, "Tyra Settings", "Configure this server's Roblox IDs, log channels, admin role, weekly minutes, or command access roles. Set a role option to control who can use that command; leave it unset for its default access.", true);
    for (const [key, value] of updates) s[key] = value;
    s.command_roles ||= {};
    if (clearCommandRoles) s.command_roles = {};
    for (const [command, roleId] of roleUpdates) s.command_roles[command] = roleId;
    await save();
    return replyEmbed(i, "Settings Saved", "Tyra settings have been saved for this server. Command role restrictions apply only in this server.", true);
  }

  if (name === "session-log") {
    const user=i.options.getUser("user"),type=i.options.getString("type"),mins=i.options.getInteger("minutes")??0,note=i.options.getString("note");
    store().sessions.push({id:store().nextSessionId++,guildId:i.guildId,loggedBy:i.user.id,type,minutes:mins,note,createdAt:new Date().toISOString(),attendees:[{userId:user.id,minutes:mins,sessions:1}]});
    await save();
    const channel=s.log_channel_id?await client.channels.fetch(s.log_channel_id).catch(()=>null):null;
    const sessionEmbed = makeEmbed(type === "training" ? "Training Session Logged" : "Shift Session Logged",
      "Activity has been added to the member's record.");
    sessionEmbed.addFields(
      { name: "Member", value: "<@" + user.id + ">", inline: true },
      { name: "Sessions Added", value: "1", inline: true },
      { name: "Minutes Added", value: String(mins), inline: true }
    );
    if (note) sessionEmbed.addFields({ name: "Note", value: note.slice(0, 1024) });
    const linked = store().links[i.guildId + ":" + user.id];
    const avatar = await getRobloxAvatar(linked?.roblox_user_id);
    if (avatar) sessionEmbed.setThumbnail(avatar);
    if (channel?.isTextBased()) await channel.send({ embeds: [sessionEmbed] });
    return replyEmbed(i, "Session Logged", "The member's activity record has been updated.", true, linked?.roblox_user_id);
  }
  if (name === "activity-adjust") {
    const user=i.options.getUser("user"),action=i.options.getString("action"),metric=i.options.getString("type"),amount=i.options.getInteger("amount"),reason=i.options.getString("reason");
    store().adjustments ||= [];store().adjustments.push({guildId:i.guildId,userId:user.id,action,metric,amount,reason,createdBy:i.user.id,createdAt:new Date().toISOString()});await save();
    const life=statsFor(i.guildId,user.id),week=statsFor(i.guildId,user.id,weekStartEastern().getTime());
    const linked = store().links[i.guildId + ":" + user.id];
    const adjustmentEmbed = makeEmbed("Activity Adjusted", "A manual activity adjustment was saved.");
    adjustmentEmbed.addFields(
      { name: "Member", value: "<@" + user.id + ">", inline: true },
      { name: "Change", value: "**" + action.toUpperCase() + "** " + amount + " " + metric, inline: true },
      { name: "Lifetime Total", value: String(life[metric]) + " " + metric, inline: true },
      { name: "This Week", value: String(week[metric]) + " " + metric, inline: true }
    );
    if (reason) adjustmentEmbed.addFields({ name: "Reason", value: reason.slice(0, 1024) });
    const avatar = await getRobloxAvatar(linked?.roblox_user_id);
    if (avatar) adjustmentEmbed.setThumbnail(avatar);
    return i.reply({ embeds: [adjustmentEmbed], ephemeral: true });
  }

  if (name === "profile" || name === "requirements") {
    const user=name==="profile"?(i.options.getUser("user")||i.user):i.user,week=statsFor(i.guildId,user.id,weekStartEastern().getTime()),life=statsFor(i.guildId,user.id);
    const link=store().links[i.guildId+":"+user.id],rank=link?.rank_name||link?.rank||"Not synced";
    const embed = makeEmbed(name === "profile" ? "Activity Profile" : "Weekly Requirements",
      name === "profile" ? "A snapshot of this member's activity." : "Your progress toward this server's weekly target.");
    embed.addFields(
      { name: "Discord Member", value: "<@" + user.id + ">", inline: true },
      { name: "Roblox Account", value: link?.roblox_username ? "[" + link.roblox_username + "](https://www.roblox.com/users/" + (link.roblox_user_id || "") + "/profile)" : "Not linked", inline: true },
      { name: "Group Rank", value: String(rank), inline: true },
      { name: "This Week", value: "**" + week.sessions + "** sessions\n**" + week.minutes + "** minutes", inline: true },
      { name: "Lifetime", value: "**" + life.sessions + "** sessions\n**" + life.minutes + "** minutes", inline: true },
      { name: "Weekly Goal", value: "**" + week.minutes + " / " + Number(s.weekly_minutes ?? 60) + " min**\n" + (week.minutes >= Number(s.weekly_minutes ?? 60) ? "🟢 Requirement complete" : "🔵 In progress"), inline: true }
    );
    if (name === "profile") {
      const hist = (store().sessions || []).filter(z => z.guildId === i.guildId && (z.attendees || []).some(v => v.userId === user.id))
        .sort((p, q) => new Date(q.createdAt) - new Date(p.createdAt)).slice(0, 5);
      embed.addFields({ name: "Recent Sessions", value: hist.length
        ? hist.map(z => { const v = z.attendees.find(k => k.userId === user.id); return "• **" + (z.type || "Session") + "** — " + Number(v?.minutes || 0) + " min · " + new Date(z.createdAt).toLocaleDateString(); }).join("\n")
        : "No sessions recorded yet." });
    }
    const avatar = await getRobloxAvatar(link?.roblox_user_id);
    if (avatar) embed.setThumbnail(avatar);
    if (link?.roblox_user_id) embed.setURL("https://www.roblox.com/users/" + link.roblox_user_id + "/profile");
    return i.reply({ embeds: [embed], ephemeral: name === "requirements" });
  }

  if (name === "leaderboard" || name === "activityreport") {
    const rows = weeklyRows(i.guildId).slice(0, name === "leaderboard" ? 10 : undefined);
    if (!rows.length) return replyEmbed(i, "Weekly Activity", "No activity has been logged this week yet.");
    const required = Number(s.weekly_minutes ?? 60);
    const body = rows.map((r, n) => (name === "leaderboard" ? (n + 1) + ". " : (r.minutes >= required ? "🟢 " : "🔴 ")) +
      "<@" + r.userId + "> — " + r.minutes + " min, " + r.sessions + " sessions" + (name === "activityreport" ? " / " + required + " min" : "")).join("\n");
    return replyEmbed(i, name === "leaderboard" ? "Weekly Leaderboard" : "Weekly Activity Report", body);
  }

  if (name === "excuse") {
    const user = i.options.getUser("user"), start = i.options.getString("start_date"), end = i.options.getString("end_date");
    const reason = i.options.getString("reason");
    const valid = v => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
    if (!valid(start) || !valid(end) || start > end) return replyEmbed(i, "Invalid Dates", "Use valid YYYY-MM-DD dates; the end date must not precede the start date.", true);
    store().excuses.push({ guildId: i.guildId, userId: user.id, start, end, reason, createdBy: i.user.id, createdAt: new Date().toISOString() });
    await save();
    return replyEmbed(i, "Member Excused", "Excused <@" + user.id + "> from **" + start + "** through **" + end + "**.", true);
  }
}
async function postLeaderboards() {
  for (const [guildId, settings] of Object.entries(store().guilds)) {
    if (!settings.leaderboard_channel_id) continue;
    try {
      const rows = weeklyRows(guildId).slice(0, 10);
      const channel = await client.channels.fetch(settings.leaderboard_channel_id);
      if (channel?.isTextBased()) await channel.send({ embeds: [makeEmbed("Weekly Leaderboard", rows.length ? rows.map((r,n) => (n+1) + ". <@" + r.userId + "> — " + r.minutes + " min, " + r.sessions + " sessions").join("\n") : "No activity logged.")] });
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
    const p = { ephemeral: true, embeds: [makeEmbed("Command Error", "Tyra encountered an error. Check the host logs.")] };
    if (i.replied || i.deferred) await i.followUp(p).catch(() => {});
    else await i.reply(p).catch(() => {});
  }
});
async function start() {
  await connectDatabase();
  console.log("PostgreSQL storage is ready.");
  await client.login(process.env.DISCORD_TOKEN);
  const botId = client.user.id;
  if (process.env.CLIENT_ID !== botId) {
    console.warn("CLIENT_ID (" + process.env.CLIENT_ID + ") does not match the logged-in bot ID (" + botId + "). Registering commands to the logged-in bot.");
  }
  const rest = new REST({ version: "10" }).setToken(process.env.DISCORD_TOKEN);
  const registered = await rest.put(Routes.applicationCommands(botId), { body: commands });
  console.log("Registered " + registered.length + " GLOBAL slash commands for bot " + botId + ": " + registered.map(x => x.name).join(", "));
  if (!OWNER_USER_ID) console.warn("OWNER_USER_ID is not set; users with Administrator or Manage Server can use management commands.");
  cron.schedule("0 0 * * 1", postLeaderboards, { timezone: "America/New_York" });
}
start().catch(e => { console.error("Tyra startup failed:", e); process.exit(1); });
process.on("unhandledRejection", e => console.error("Unhandled rejection:", e));
process.on("SIGINT", async () => { await closeDatabase().catch(() => {}); process.exit(0); });
process.on("SIGTERM", async () => { await closeDatabase().catch(() => {}); process.exit(0); });
