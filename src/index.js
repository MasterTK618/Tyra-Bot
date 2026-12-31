require("dotenv").config();
const {
  Client, GatewayIntentBits, REST, Routes, Events, ActivityType,
  SlashCommandBuilder, PermissionFlagsBits, ChannelType, MessageFlags,
  ContainerBuilder, TextDisplayBuilder, SectionBuilder, ThumbnailBuilder,
  SeparatorBuilder, SeparatorSpacingSize, ActionRowBuilder, ButtonBuilder,
  ButtonStyle, StringSelectMenuBuilder, RoleSelectMenuBuilder, ChannelSelectMenuBuilder,
  UserSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle
} = require("discord.js");
const cron = require("node-cron");
const http = require("node:http");
const crypto = require("node:crypto");
const { connectDatabase, store, save, closeDatabase } = require("./database");

for (const key of ["DISCORD_TOKEN", "CLIENT_ID"]) {
  if (!process.env[key]) {
    console.error("Missing environment variable: " + key);
    process.exit(1);
  }
}
const OWNER_USER_ID = (process.env.OWNER_USER_ID || "").trim();
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.GuildMembers] });
let unsavedMessageCount = 0;
let messageSaveInProgress = false;
const TYRA_COLOR = 0x2878D0;
const TYRA_DARK_BLUE = 0x174A7E;
const ROBLOX_API_PORT = Number(process.env.PORT || process.env.SERVER_PORT || 9577);
function makeCard(title, description, accent = TYRA_COLOR) {
  const card = new ContainerBuilder().setAccentColor(accent);
  card.addTextDisplayComponents(new TextDisplayBuilder().setContent("# " + title));
  if (description) card.addTextDisplayComponents(new TextDisplayBuilder().setContent(description));
  card.addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true));
  card.addTextDisplayComponents(new TextDisplayBuilder().setContent("-# TYRA  •  Activity Management"));
  return card;
}
function addCardText(card, content) {
  card.addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
  return card;
}
function v2Flags(ephemeral = false) {
  return MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0);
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
async function replyCard(i, title, description, ephemeral = false, robloxUserId = null) {
  const card = new ContainerBuilder().setAccentColor(TYRA_COLOR);
  card.addTextDisplayComponents(new TextDisplayBuilder().setContent("# " + title));
  const avatar = await getRobloxAvatar(robloxUserId);
  if (avatar) {
    card.addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(description || ""))
      .setThumbnailAccessory(new ThumbnailBuilder().setURL(avatar).setDescription("Roblox avatar")));
  } else if (description) {
    card.addTextDisplayComponents(new TextDisplayBuilder().setContent(description));
  }
  card.addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true));
  card.addTextDisplayComponents(new TextDisplayBuilder().setContent("-# TYRA  •  Activity Management"));
  return i.reply({ components: [card], flags: v2Flags(ephemeral), allowedMentions: { parse: [] } });
}
const commands = [
  new SlashCommandBuilder().setName("session-log").setDescription("Open the interactive shift or training session logger.")
    .addStringOption(o => o.setName("type").setDescription("Session type").setRequired(true).addChoices({name:"Shift",value:"shift"},{name:"Training",value:"training"})),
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
  new SlashCommandBuilder().setName("settings").setDescription("Open Tyra's server settings panel."),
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
function roleIdList(value) { return !value ? [] : (Array.isArray(value) ? value.filter(Boolean) : [value]); }
function memberHasAnyRole(i, roles) { return roleIdList(roles).some(id => i.member?.roles?.cache?.has(id)); }
function canUseCommand(i, settings) {
  if (canManage(i)) return true;
  const allowedRoles = roleIdList(settings.command_roles?.[i.commandName]);
  if (allowedRoles.length) return memberHasAnyRole(i, allowedRoles);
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
    group_id: null, place_id: null, min_group_rank: null, min_group_rank_name: null, log_channel_id: null, leaderboard_channel_id: null,
    admin_role_ids: [], admin_role_id: null, command_roles: {}, weekly_minutes: 60, weekly_messages: 0, timezone: "America/New_York", bloxlink_key: null, bloxlink_last_sync: null, bloxlink_sync_count: 0, bloxlink_sync_status: "Never synced"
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
function messageWeekKey(guildId, userId, weekStart = weekStartEastern()) {
  return guildId + ":" + userId + ":" + weekStart.toISOString();
}
function messagesThisWeek(guildId, userId) {
  return Number(store().message_counts?.[messageWeekKey(guildId, userId)] || 0);
}
async function flushMessageCounts() {
  if (!unsavedMessageCount || messageSaveInProgress) return;
  messageSaveInProgress = true;
  const batch = unsavedMessageCount;
  unsavedMessageCount = 0;
  try { await save(); }
  catch (error) {
    unsavedMessageCount += batch;
    console.error("Could not save Discord message counts:", error.message);
  }
  finally { messageSaveInProgress = false; }
}
function weeklyRows(guildId){
  const since=weekStartEastern().getTime(),ids=new Set();
  for(const x of store().sessions||[])if(x.guildId===guildId)for(const v of x.attendees||[])ids.add(v.userId);
  for(const x of store().adjustments||[])if(x.guildId===guildId)ids.add(x.userId);
  for (const key of Object.keys(store().message_counts || {})) if (key.startsWith(guildId + ":")) {
    const parts = key.split(":");
    if (parts.slice(2).join(":") === weekStartEastern().toISOString()) ids.add(parts[1]);
  }
  return [...ids].map(userId=>({userId,...statsFor(guildId,userId,since),messages:messagesThisWeek(guildId,userId)})).sort((a,b)=>b.minutes-a.minutes||b.sessions-a.sessions||b.messages-a.messages);
}
function minutesFor(guildId,userId){return statsFor(guildId,userId,weekStartEastern().getTime()).minutes;}

async function handle(i) {
  if (!i.guildId) return replyCard(i, "Server Only", "Use Tyra inside a server.", true);
  const s = getSettings(i.guildId);
  const name = i.commandName;
  if (!canUseCommand(i, s)) {
    const configuredRole = s.command_roles?.[name];
    const detail = configuredRole
      ? "You need the configured role <@&" + configuredRole + "> or Administrator / Manage Server permission."
      : "This command is restricted by default. An administrator can assign an allowed role in /settings.";
    return replyCard(i, "Permission Required", detail, true);
  }

  if (name === "settings") {
    if (!canManage(i)) return replyCard(i, "Access Restricted", "You need **Administrator** or **Manage Server** permission to open server settings.", true);
    return i.reply({ components: [settingsDashboard(i.guild, s)], flags: v2Flags(true) });
  }

  if (name === "session-log") {
    const type = i.options.getString("type");
    const key = i.guildId + ":" + i.user.id;
    sessionDrafts.set(key, { guildId: i.guildId, createdBy: i.user.id, type, selectedRole: type === "training" ? "host" : "host",
      selections: { host: [], cohost: [], trainers: [], assistants: [], supervisors: [], rankers: [], attendees: [] } });
    return i.reply({ components: [sessionLoggerCard(sessionDrafts.get(key))], flags: v2Flags(true) });
  }
  if (name === "activity-adjust") {
    const user=i.options.getUser("user"),action=i.options.getString("action"),metric=i.options.getString("type"),amount=i.options.getInteger("amount"),reason=i.options.getString("reason");
    store().adjustments ||= [];store().adjustments.push({guildId:i.guildId,userId:user.id,action,metric,amount,reason,createdBy:i.user.id,createdAt:new Date().toISOString()});await save();
    const life=statsFor(i.guildId,user.id),week=statsFor(i.guildId,user.id,weekStartEastern().getTime());
    const linked = store().links[i.guildId + ":" + user.id];
    const adjustmentCard = makeCard("Activity Adjusted", "A manual activity adjustment was saved.");
    addCardText(adjustmentCard, "**Member**  <@" + user.id + ">\n**Change**  " + action.toUpperCase() + " " + amount + " " + metric + "\n**Lifetime total**  " + life[metric] + " " + metric + "\n**This week**  " + week[metric] + " " + metric + (reason ? "\n**Reason**  " + reason.slice(0, 800) : ""));
    const avatar = await getRobloxAvatar(linked?.roblox_user_id);
    if (avatar) adjustmentCard.addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent("**Roblox account**"))
      .setThumbnailAccessory(new ThumbnailBuilder().setURL(avatar).setDescription("Roblox avatar")));
    return i.reply({ components: [adjustmentCard], flags: v2Flags(true), allowedMentions: { parse: [] } });
  }

  if (name === "profile" || name === "requirements") {
    const user = name === "profile" ? (i.options.getUser("user") || i.user) : i.user;
    const week = statsFor(i.guildId, user.id, weekStartEastern().getTime());
    const life = statsFor(i.guildId, user.id);
    const link = store().links[i.guildId + ":" + user.id];
    const rank = link?.rank_name || link?.rank || "Not synced";
    const teams = Array.isArray(s.teams) ? s.teams : [];
    const guildMember = await i.guild.members.fetch(user.id).catch(() => null);
    const memberRoleIds = new Set(guildMember ? [...guildMember.roles.cache.keys()] : []);
    const memberTeam = teams.find(team => (team.role_ids || []).some(roleId => memberRoleIds.has(roleId)));
    const messageGoal = Number(s.weekly_messages || 0);
    const messageProgress = messagesThisWeek(i.guildId, user.id);
    const minuteGoal = Number(s.weekly_minutes ?? 60);
    const teamGoals = (memberTeam?.requirements || []).filter(goal => Number(goal.amount) > 0);
    const metricValues = { minutes: week.minutes, sessions: week.sessions, messages: messageProgress };
    const activeGoals = teamGoals.length ? teamGoals : [
      { metric: "minutes", amount: minuteGoal },
      ...(messageGoal > 0 ? [{ metric: "messages", amount: messageGoal }] : [])
    ];
    const goalLines = activeGoals.map(goal => {
      const metric = ["minutes", "sessions", "messages"].includes(goal.metric) ? goal.metric : "minutes";
      return "**" + requirementMetricLabel(metric).toUpperCase() + "**  " + metricValues[metric] + " / " + goal.amount + "  " + (metricValues[metric] >= Number(goal.amount) ? "🟢" : "🔵");
    });

    const profileCard = makeCard(
      name === "profile" ? "Activity Profile" : "Weekly Requirements",
      name === "profile" ? "A quick look at this member's activity." : "Your progress for this week."
    );
    const identity = "<@" + user.id + ">  ·  " +
      (link?.roblox_username
        ? "[" + link.roblox_username + "](https://www.roblox.com/users/" + (link.roblox_user_id || "") + "/profile)"
        : "Roblox not linked") +
      "\n**Rank**  " + rank;
    const avatar = await getRobloxAvatar(link?.roblox_user_id);
    if (avatar) {
      profileCard.addSectionComponents(new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(identity))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(avatar).setDescription("Roblox avatar")));
    } else {
      addCardText(profileCard, identity);
    }

    if (memberTeam) addCardText(profileCard, "**TEAM**  " + memberTeam.name);
    const statsText = "**THIS WEEK**  " + week.minutes + " min  ·  " + week.sessions + " sessions" +
      "\n**LIFETIME**  " + life.minutes + " min  ·  " + life.sessions + " sessions";
    addCardText(profileCard, statsText);
    addCardText(profileCard, "**WEEKLY REQUIREMENTS**\n" + goalLines.join("\n"));
    return i.reply({ components: [profileCard], flags: v2Flags(name === "requirements"), allowedMentions: { parse: [] } });
  }

  if (name === "leaderboard" || name === "activityreport") {
    const allRows = weeklyRows(i.guildId);
    if (!allRows.length) return replyCard(i, "Weekly Activity", "No activity has been logged this week yet.");
    const rows = allRows;
    const required = Number(s.weekly_minutes ?? 60);
    const messageRequired = Number(s.weekly_messages || 0);
    const formatRow = (r, n, report = false, team = null) => {
      const goals = (team?.requirements || []).filter(goal => Number(goal.amount) > 0);
      const checks = goals.length ? goals : [{ metric: "minutes", amount: required }, ...(messageRequired > 0 ? [{ metric: "messages", amount: messageRequired }] : [])];
      const values = { minutes: r.minutes, sessions: r.sessions, messages: r.messages };
      const passed = checks.every(goal => values[goal.metric] >= Number(goal.amount));
      return (report ? (passed ? "🟢 " : "🔴 ") : (n + 1) + ". ") +
        "<@" + r.userId + "> — " + r.minutes + " min, " + r.sessions + " sessions" +
        (r.messages > 0 ? ", " + r.messages + " messages" : "") +
        (report ? " · " + checks.map(goal => values[goal.metric] + "/" + goal.amount + " " + goal.metric).join(" · ") : "");
    };
    const board = makeCard(name === "leaderboard" ? "Weekly Leaderboard" : "Weekly Activity Report",
      "Activity standings for this server · Week of " + weekStartEastern().toLocaleDateString());
    if (Array.isArray(s.teams) && s.teams.length) {
      const assigned = new Set();
      for (const team of s.teams) {
        const roleIds = new Set(team.role_ids || []);
        const teamRows = [];
        for (const r of rows) {
          const member = await i.guild.members.fetch(r.userId).catch(() => null);
          if (member && [...member.roles.cache.keys()].some(roleId => roleIds.has(roleId))) {
            assigned.add(r.userId);
            if (teamRows.length < 10) teamRows.push(r);
          }
        }
        addCardText(board, "**" + team.name.toUpperCase() + "**" +
          (teamRows.length ? "\n" + teamRows.map((r, n) => formatRow(r, n, name === "activityreport", team)).join("\n") : "\nNo activity this week."));
      }
      const unassigned = rows.filter(r => !assigned.has(r.userId)).slice(0, 10);
      if (unassigned.length) addCardText(board, "**UNASSIGNED**\n" + unassigned.map((r, n) => formatRow(r, n, name === "activityreport")).join("\n"));
    } else {
      const displayRows = name === "leaderboard" ? rows.slice(0, 10) : rows;
      addCardText(board, displayRows.map((r, n) => formatRow(r, n, name === "activityreport")).join("\n"));
    }
    return i.reply({ components: [board], flags: v2Flags(false), allowedMentions: { parse: [] } });
  }

  if (name === "excuse") {
    const user = i.options.getUser("user"), start = i.options.getString("start_date"), end = i.options.getString("end_date");
    const reason = i.options.getString("reason");
    const valid = v => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
    if (!valid(start) || !valid(end) || start > end) return replyCard(i, "Invalid Dates", "Use valid YYYY-MM-DD dates; the end date must not precede the start date.", true);
    store().excuses.push({ guildId: i.guildId, userId: user.id, start, end, reason, createdBy: i.user.id, createdAt: new Date().toISOString() });
    await save();
    return replyCard(i, "Member Excused", "Excused <@" + user.id + "> from **" + start + "** through **" + end + "**.", true);
  }
}
const sessionDrafts = new Map();
const TRAINING_ROLES = [
  ["host", "Host", 1], ["cohost", "Co-Host", 1], ["trainers", "Trainers", 3],
  ["assistants", "Assistants", 6], ["supervisors", "Supervisors", null], ["rankers", "Rankers", null]
];
const SHIFT_ROLES = [["host", "Host", 1], ["cohost", "Co-Host", 1], ["attendees", "Attendees", null]];
function sessionRoles(type) { return type === "training" ? TRAINING_ROLES : SHIFT_ROLES; }
function sessionLoggerCard(draft) {
  const roles = sessionRoles(draft.type);
  const card = makeCard(draft.type === "training" ? "TRAINING SESSION LOGGER" : "SHIFT SESSION LOGGER",
    "Choose a position, then select the members who participated. **Every selected member receives exactly 1 session credit.** All credits count toward the same session total.");
  addCardText(card, roles.map(([key,label,limit]) => "**" + label + "**  " + draft.selections[key].length + (limit ? " / " + limit : " selected")).join("\n"));
  card.addActionRowComponents(new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder().setCustomId("tyra_session:position").setPlaceholder("Choose a position to fill")
      .addOptions(roles.map(([value,label,limit]) => ({ label: label + (limit ? " (" + limit + ")" : ""), value })))
  ));
  const selectedRole = draft.selectedRole || roles[0][0];
  const role = roles.find(x => x[0] === selectedRole) || roles[0];
  const remaining = role[2] ? Math.max(1, role[2] - draft.selections[selectedRole].length) : 25;
  card.addActionRowComponents(new ActionRowBuilder().addComponents(
    new UserSelectMenuBuilder().setCustomId("tyra_session:members").setPlaceholder("Select " + role[1].toLowerCase())
      .setMinValues(1).setMaxValues(Math.min(25, remaining))
  ));
  card.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("tyra_session:submit").setLabel("Log session").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("tyra_session:cancel").setLabel("Cancel").setStyle(ButtonStyle.Secondary)
  ));
  return card;
}
async function handleSessionInteraction(i) {
  if (!i.customId?.startsWith("tyra_session:")) return false;
  if (!i.guildId) return true;
  const s = getSettings(i.guildId);
  const allowedRoles = roleIdList(s.command_roles?.["session-log"]);
  if (!canManage(i) && !(allowedRoles.length && memberHasAnyRole(i, allowedRoles))) {
    await i.reply({ components: [makeCard("Permission Required", "You no longer have permission to log sessions.")], flags: v2Flags(true) });
    return true;
  }
  const key = i.guildId + ":" + i.user.id;
  const draft = sessionDrafts.get(key);
  if (!draft) {
    await i.reply({ components: [makeCard("Session Expired", "Run /session-log again to start a new session record.")], flags: v2Flags(true) });
    return true;
  }
  const action = i.customId.slice("tyra_session:".length);
  if (action === "position" && i.isStringSelectMenu()) {
    draft.selectedRole = i.values[0];
    await i.update({ components: [sessionLoggerCard(draft)] });
    return true;
  }
  if (action === "members" && i.isUserSelectMenu()) {
    const roles = sessionRoles(draft.type);
    const role = roles.find(x => x[0] === (draft.selectedRole || roles[0][0]));
    if (!role) return true;
    const existing = draft.selections[role[0]];
    const assignedElsewhere = new Set(Object.entries(draft.selections).filter(([k]) => k !== role[0]).flatMap(([,ids]) => ids));
    const uniqueNew = i.users.map(u => u.id).filter(id => !assignedElsewhere.has(id) && !existing.includes(id));
    const capacity = role[2] ? Math.max(0, role[2] - existing.length) : 25;
    draft.selections[role[0]] = existing.concat(uniqueNew.slice(0, capacity));
    await i.update({ components: [sessionLoggerCard(draft)] });
    return true;
  }
  if (action === "cancel") {
    sessionDrafts.delete(key);
    await i.update({ components: [makeCard("Session Cancelled", "No session credits were added.")] });
    return true;
  }
  if (action === "submit") {
    const attendees = sessionRoles(draft.type).flatMap(([role]) => draft.selections[role].map(userId => ({ userId, role, minutes: 0, sessions: 1 })));
    if (!attendees.length) {
      await i.reply({ components: [makeCard("No Members Selected", "Select at least one participant before logging this session.")], flags: v2Flags(true) });
      return true;
    }
    const session = { id: store().nextSessionId++, guildId: i.guildId, loggedBy: i.user.id, type: draft.type, minutes: 0, createdAt: new Date().toISOString(), attendees };
    store().sessions.push(session);
    await save();
    sessionDrafts.delete(key);
    const card = makeCard(draft.type === "training" ? "TRAINING SESSION RECORDED" : "SHIFT SESSION RECORDED",
      attendees.length + " participants received **1 session credit each**.");
    for (const [role,label] of sessionRoles(draft.type)) {
      const ids = draft.selections[role];
      if (ids.length) addCardText(card, "**" + label.toUpperCase() + "**\n" + ids.map(id => "<@" + id + ">").join(" · "));
    }
    addCardText(card, "-# Logged by <@" + i.user.id + "> · " + new Date(session.createdAt).toLocaleString());
    const channel = s.log_channel_id ? await client.channels.fetch(s.log_channel_id).catch(() => null) : null;
    if (channel?.isTextBased()) await channel.send({ components: [card], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
    await i.update({ components: [makeCard("Session Logged", attendees.length + " members each received **1 session credit**. All credits were added to the shared session total.")] });
    return true;
  }
  return true;
}

const COMMAND_LABELS = [
  ["session-log", "Session logging"], ["activity-adjust", "Activity adjustments"],
  ["profile", "Activity profiles"], ["requirements", "Weekly requirements"],
  ["leaderboard", "Leaderboard"], ["activityreport", "Activity reports"], ["excuse", "Member excuses"]
];
function panelContainer(title, description) {
  const box = makeCard(title, description);
  return box;
}
function settingsDashboard(guild, s) {
  const card = panelContainer("SERVER SETTINGS", "**" + guild.name + "**");
  addCardText(card, "**Group**  " + (s.group_id || "Not set") +
    "\n**Game**  " + (s.place_id || "Not set") +
    "\n**Weekly goal**  " + Number(s.weekly_minutes ?? 60) + " min" +
    "\n**Logs**  " + (s.log_channel_id ? "<#" + s.log_channel_id + ">" : "Not set") +
    "\n**Leaderboard**  " + (s.leaderboard_channel_id ? "<#" + s.leaderboard_channel_id + ">" : "Not set"));
  card.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("tyra_settings:general").setLabel("General").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("tyra_settings:channels").setLabel("Channels").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("tyra_settings:permissions").setLabel("Permissions").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("tyra_settings:developer").setLabel("Developer").setStyle(ButtonStyle.Secondary)
  ));
  card.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("tyra_settings:teams").setLabel("Teams").setStyle(ButtonStyle.Success)
  ));
  return card;
}
function settingsTeams(s, selectedTeamId = null) {
  s.teams ||= [];
  const selected = s.teams.find(team => team.id === selectedTeamId) || null;
  const card = panelContainer("ACTIVITY TEAMS", "Create teams and assign members to organize their activity profiles.");
  addCardText(card, s.teams.length
    ? s.teams.map(team => "**" + team.name + "**  ·  " + (team.role_ids || []).length + " roles").join("\n")
    : "No teams created yet.");
  card.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("tyra_settings:team_create").setLabel("Create team").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("tyra_settings:home").setLabel("Back").setStyle(ButtonStyle.Secondary)
  ));
  if (s.teams.length) {
    card.addActionRowComponents(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId("tyra_settings:team_select").setPlaceholder("Choose a team to manage")
        .addOptions(s.teams.slice(0, 25).map(team => ({ label: team.name.slice(0, 100), value: team.id, description: (team.role_ids || []).length + " roles", default: selected?.id === team.id })))
    ));
  }
  if (selected) {
    const roleIds = selected.role_ids || [];
    const roleMentions = roleIds.map(id => "<@&" + id + ">").join(", ");
    const requirements = (selected.requirements || []).filter(goal => Number(goal.amount) > 0);
    addCardText(card, "**Selected team: " + selected.name + "**\n**Assigned roles**\n" + (roleMentions || "No roles assigned.") +
      "\n\n**Requirements**\n" + (requirements.length ? requirements.map((goal, index) => (index + 1) + ". " + goal.amount + " " + requirementMetricLabel(goal.metric)).join("\n") : "Not set.") +
      "\n\nMembers with these Discord roles will automatically belong to this team.");
    card.addActionRowComponents(new ActionRowBuilder().addComponents(
      new RoleSelectMenuBuilder().setCustomId("tyra_settings:team_roles:" + selected.id).setPlaceholder("Select roles for " + selected.name).setMinValues(0).setMaxValues(25).setDefaultRoles(...roleIds)
    ));
    card.addActionRowComponents(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("tyra_settings:team_requirements:" + selected.id).setLabel("Set requirements").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("tyra_settings:team_delete:" + selected.id).setLabel("Delete team").setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId("tyra_settings:teams").setLabel("Done").setStyle(ButtonStyle.Secondary)
    ));
  }
  return card;
}
function requirementMetricLabel(metric) {
  return ({ minutes: "Minutes Ingame", sessions: "Sessions", messages: "Discord Messages" })[metric] || "Minutes Ingame";
}
function normalizeRequirementMetric(metric) {
  const value = String(metric || "").trim().toLowerCase();
  if (["minutes", "minute", "minutes ingame", "ingame minutes", "in-game minutes"].includes(value)) return "minutes";
  if (["sessions", "session"].includes(value)) return "sessions";
  if (["messages", "message", "discord messages", "discord message"].includes(value)) return "messages";
  return value;
}
function teamRequirementsModal(team) {
  const goals = team.requirements || [];
  const first = goals[0] || { metric: "minutes", amount: 60 };
  const second = goals[1] || { metric: "sessions", amount: 0 };
  return new ModalBuilder().setCustomId("tyra_settings:modal_team_requirements:" + team.id).setTitle("Team requirements").addComponents(
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("metric_1").setLabel("Requirement 1 metric").setPlaceholder("Sessions, Minutes Ingame, Discord Messages").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(20).setValue(requirementMetricLabel(normalizeRequirementMetric(first.metric)))),
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("amount_1").setLabel("Requirement 1 amount (0 = off)").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(8).setValue(String(first.amount ?? 0))),
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("metric_2").setLabel("Requirement 2 metric").setPlaceholder("Sessions, Minutes Ingame, Discord Messages").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(20).setValue(requirementMetricLabel(normalizeRequirementMetric(second.metric)))),
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("amount_2").setLabel("Requirement 2 amount (0 = off)").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(8).setValue(String(second.amount ?? 0)))
  );
}
function teamCreateModal() {
  return new ModalBuilder().setCustomId("tyra_settings:modal_team_create").setTitle("Create activity team").addComponents(
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("team_name").setLabel("Team name").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(40).setPlaceholder("e.g. Management"))
  );
}
function settingsDeveloper(s) {
  const card = panelContainer("DEVELOPER", "Integrations, API keys and Roblox scripts.");
  addCardText(card, "**Bloxlink**  " + (s.bloxlink_key ? "API key connected" : "API key not added") +
    "\n**Roblox activity**  " + (s.roblox_api_secret_hash ? "Game key generated" : "Game key not generated") +
    "\n**Minimum Roblox rank**  " + (s.min_group_rank_name ? s.min_group_rank_name + " and above" : "Not set"));
  card.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("tyra_settings:bloxlink").setLabel("Bloxlink API").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("tyra_settings:roblox").setLabel("Roblox scripts").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("tyra_settings:home").setLabel("Back").setStyle(ButtonStyle.Secondary)
  ));
  return card;
}
function settingsGeneral(guild, s) {
  const card = panelContainer("GENERAL", "Group, game and weekly goals.");
  addCardText(card, "**Roblox group ID**\n" + (s.group_id || "Not set") +
    "\n\n**Game Place ID**\n" + (s.place_id || "Not set") +
    "\n\n**Weekly requirement**\n" + Number(s.weekly_minutes ?? 60) + " minutes" +
    "\n\n**Weekly Discord messages**\n" + (Number(s.weekly_messages || 0) > 0 ? Number(s.weekly_messages) + " messages" : "Disabled"));
  card.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("tyra_settings:edit_general").setLabel("Edit settings").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("tyra_settings:home").setLabel("Back").setStyle(ButtonStyle.Secondary)
  ));
  return card;
}
function settingsChannels(guild, s) {
  const staffRoles = roleIdList(s.admin_role_ids || s.admin_role_id);
  const card = panelContainer("CHANNELS", "Logs, leaderboard and staff access.");
  addCardText(card, "**Activity logs**\n" + (s.log_channel_id ? "<#" + s.log_channel_id + ">" : "Not configured") +
    "\n\n**Leaderboard posts**\n" + (s.leaderboard_channel_id ? "<#" + s.leaderboard_channel_id + ">" : "Not configured") +
    "\n\n**Private log access roles**\n" + (staffRoles.length ? staffRoles.map(id => "<@&" + id + ">").join(", ") : "Not configured"));
  card.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ChannelSelectMenuBuilder().setCustomId("tyra_settings:log_channel").setPlaceholder("Activity log channel").addChannelTypes(ChannelType.GuildText).setMinValues(1).setMaxValues(1)
  ));
  card.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ChannelSelectMenuBuilder().setCustomId("tyra_settings:leaderboard_channel").setPlaceholder("Leaderboard channel").addChannelTypes(ChannelType.GuildText).setMinValues(1).setMaxValues(1)
  ));
  card.addActionRowComponents(new ActionRowBuilder().addComponents(
    new RoleSelectMenuBuilder().setCustomId("tyra_settings:admin_roles").setPlaceholder("Select staff roles").setMinValues(0).setMaxValues(25).setDefaultRoles(...staffRoles)
  ));
  card.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("tyra_settings:create_logs").setLabel("Create log channel").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("tyra_settings:home").setLabel("Back").setStyle(ButtonStyle.Secondary)
  ));
  return card;
}
function settingsBloxlink(s) {
  const card = panelContainer("BLOXLINK", "Roblox account sync.");
  addCardText(card, "**API key**  " + (s.bloxlink_key ? "Connected" : "Not added") +
    "\n**Last refresh**  " + (s.bloxlink_last_sync ? new Date(s.bloxlink_last_sync).toLocaleString() : "Never") +
    "\n**Last result**  " + (s.bloxlink_sync_status || "Never synced") +
    "\n\nAuto-syncs daily.");
  card.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("tyra_settings:bloxlink_key").setLabel(s.bloxlink_key ? "Change API key" : "Add API key").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("tyra_settings:bloxlink_refresh").setLabel("Refresh now").setStyle(ButtonStyle.Success).setDisabled(!s.bloxlink_key)
  ));
  card.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("tyra_settings:bloxlink_remove").setLabel("Remove API key").setStyle(ButtonStyle.Danger).setDisabled(!s.bloxlink_key),
    new ButtonBuilder().setCustomId("tyra_settings:developer").setLabel("Back").setStyle(ButtonStyle.Secondary)
  ));
  return card;
}
function buildRobloxServerScript() {
  return `-- TYRA Roblox Activity Tracker
-- Place this Script in ServerScriptService.
-- Enable HTTP Requests in Game Settings > Security.

local Players = game:GetService("Players")
local HttpService = game:GetService("HttpService")

local API_URL = "https://YOUR-HTTPS-HOST/api/roblox/activity"
local GAME_KEY = HttpService:GetSecret("TYRA_GAME_KEY")
local HEARTBEAT_SECONDS = 60
local active = {}

local function send(action, player, seconds)
  local body = {
    action = action,
    robloxUserId = tostring(player.UserId),
    placeId = tostring(game.PlaceId),
    seconds = seconds,
  }
  local ok, response = pcall(function()
    return HttpService:RequestAsync({
      Url = API_URL,
      Method = "POST",
      Headers = {
        ["x-api-key"] = GAME_KEY,
        ["Content-Type"] = "application/json",
      },
      Body = HttpService:JSONEncode(body),
    })
  end)
  if not ok or not response.Success then
    warn("[Tyra] Activity request failed:", ok and response.StatusCode or response)
    return nil
  end
  local decoded, data = pcall(HttpService.JSONDecode, HttpService, response.Body)
  return decoded and data or nil
end

local function track(player)
  local result = send("check", player)
  if not result or result.eligible ~= true or player.Parent ~= Players then return end
  active[player.UserId] = os.clock()
  print("[Tyra] Tracking:", player.Name)
  task.spawn(function()
    while player.Parent == Players and active[player.UserId] do
      task.wait(HEARTBEAT_SECONDS)
      if player.Parent ~= Players or not active[player.UserId] then break end
      local elapsed = math.clamp(math.floor(os.clock() - active[player.UserId]), 1, 90)
      local saved = send("heartbeat", player, elapsed)
      if saved and saved.eligible then
        active[player.UserId] = os.clock()
      else
        active[player.UserId] = nil
        break
      end
    end
  end)
end

Players.PlayerAdded:Connect(track)
Players.PlayerRemoving:Connect(function(player)
  local started = active[player.UserId]
  active[player.UserId] = nil
  if started then
    local elapsed = math.floor(os.clock() - started)
    if elapsed > 0 then send("heartbeat", player, math.clamp(elapsed, 1, 90)) end
  end
end)
for _, player in ipairs(Players:GetPlayers()) do task.spawn(track, player) end
`;
}
function settingsRoblox(s, groupRoles = []) {
  const rankSet = Number.isInteger(Number(s.min_group_rank)) && s.min_group_rank !== null && s.min_group_rank !== undefined;
  const rankText = rankSet ? (s.min_group_rank_name || ("Rank " + s.min_group_rank)) + " (rank " + s.min_group_rank + ") and above" : "Not selected";
  const card = panelContainer("ROBLOX GAME", "Track staff by their Roblox group rank.");
  addCardText(card, "**Group**  " + (s.group_id || "Set a group ID in General") +
    "\n**Minimum rank**  " + rankText +
    "\n**Place ID**  " + (s.place_id || "Not set") +
    "\n**Game key**  " + (s.roblox_api_secret_hash ? "Generated" : "Not generated"));
  if (groupRoles.length) {
    card.addActionRowComponents(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId("tyra_settings:minimum_group_rank").setPlaceholder("Choose minimum group rank")
        .addOptions(groupRoles.slice(0, 25).map(role => ({ label: (role.name + " · rank " + role.rank).slice(0, 100), value: String(role.rank), description: ("Track this rank and all higher ranks").slice(0, 100), default: rankSet && Number(s.min_group_rank) === Number(role.rank) })))
    ));
  }
  card.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("tyra_settings:load_group_ranks").setLabel("Load group ranks").setStyle(ButtonStyle.Primary).setDisabled(!s.group_id),
    new ButtonBuilder().setCustomId("tyra_settings:game_key").setLabel(s.roblox_api_secret_hash ? "Rotate game key" : "Generate game key").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("tyra_settings:generate_script").setLabel("Generate script").setStyle(ButtonStyle.Success)
  ));
  card.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("tyra_settings:developer").setLabel("Back").setStyle(ButtonStyle.Secondary)
  ));
  return card;
}
async function fetchRobloxGroupRoles(groupId) {
  if (!/^\d+$/.test(String(groupId || ""))) throw new Error("Add a valid Roblox group ID in General settings first.");
  const response = await fetch("https://groups.roblox.com/v1/groups/" + encodeURIComponent(groupId) + "/roles");
  if (!response.ok) throw new Error("Roblox could not load this group's ranks (HTTP " + response.status + ").");
  const data = await response.json();
  const roles = Array.isArray(data.roles) ? data.roles : [];
  if (!roles.length) throw new Error("No ranks were returned for this group.");

  // Discord select menus require every option value to be unique.
  // Keep one Roblox role per rank and reject missing/invalid rank values.
  const seenRanks = new Set();
  return roles
    .filter(role => {
      if (role.rank === null || role.rank === undefined || role.rank === "") return false;
      const rank = Number(role.rank);
      if (!Number.isInteger(rank) || rank < 0 || rank > 255 || seenRanks.has(rank)) return false;
      seenRanks.add(rank);
      return true;
    })
    .sort((a, b) => Number(a.rank) - Number(b.rank));
}
function bloxlinkKeyModal() {
  return new ModalBuilder().setCustomId("tyra_settings:modal_bloxlink_key").setTitle("Bloxlink API key").addComponents(
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("api_key").setLabel("Server API key").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(500).setPlaceholder("Paste your Bloxlink server API key"))
  );
}
async function syncBloxlinkGuild(guild, settings) {
  if (!settings.bloxlink_key) throw new Error("Add a Bloxlink API key in /settings first.");
  const members = await guild.members.fetch();
  let updated = 0, unlinked = 0, failed = 0, checked = 0;
  const groupId = String(settings.group_id || "");
  for (const member of members.values()) {
    if (member.user.bot) continue;
    checked++;
    try {
      const response = await fetch("https://api.blox.link/v4/public/guilds/" + guild.id + "/discord-to-roblox/" + member.id, {
        headers: { Authorization: settings.bloxlink_key }
      });
      const data = await response.json().catch(() => ({}));
      if (response.status === 401 || response.status === 403 || data.error) {
        if (response.status === 401 || response.status === 403) throw new Error("Bloxlink rejected the API key (HTTP " + response.status + ").");
        if (response.status === 429) throw new Error("Bloxlink rate limit reached. Try again later.");
        failed++;
      } else if (response.status === 404 || (!data.robloxID && response.ok)) {
        delete store().links[guild.id + ":" + member.id];
        unlinked++;
      } else if (!response.ok) {
        if (response.status === 429) throw new Error("Bloxlink rate limit reached. Try again later.");
        failed++;
      } else {
        const roblox = data.resolved?.roblox || {};
        const groups = Array.isArray(roblox.groups) ? roblox.groups : [];
        let rankName = null, rankNumber = null;
        if (groupId) {
          const group = groups.find(x => String(x.group?.id) === groupId) ||
            (Array.isArray(roblox.groupsv2) ? roblox.groupsv2.map(x => x[groupId]).find(Boolean) : null);
          if (group?.role) { rankName = group.role.name || null; rankNumber = group.role.rank ?? null; }
        }
        store().links[guild.id + ":" + member.id] = {
          ...(store().links[guild.id + ":" + member.id] || {}),
          roblox_user_id: String(data.robloxID),
          roblox_username: roblox.name || roblox.username || null,
          rank_name: rankName,
          rank: rankNumber,
          rank_group_id: groupId || null,
          bloxlink_synced_at: new Date().toISOString()
        };
        updated++;
      }
    } catch (error) {
      failed++;
      if (/rejected the API key|rate limit reached/.test(error.message)) throw error;
      console.warn("Bloxlink sync failed for member " + member.id + ":", error.message);
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  settings.bloxlink_last_sync = new Date().toISOString();
  settings.bloxlink_sync_count = updated;
  settings.bloxlink_sync_status = checked + " checked · " + updated + " linked · " + unlinked + " unlinked · " + failed + " failed";
  await save();
  return { checked, updated, unlinked, failed };
}
async function settingsBloxlinkRefresh(i, s) {
  await i.deferUpdate();
  try {
    const result = await syncBloxlinkGuild(i.guild, s);
    await i.editReply({ components: [settingsBloxlink(s)] });
    return result;
  } catch (error) {
    s.bloxlink_sync_status = "Refresh failed: " + error.message.slice(0, 160);
    await save().catch(() => {});
    await i.editReply({ components: [settingsBloxlink(s)] });
    console.error("Bloxlink refresh failed for " + i.guildId + ":", error);
  }
}
function settingsPermissions(guild, s) {
  const card = panelContainer("PERMISSIONS", "Choose a command and its allowed roles.");
  const lines = COMMAND_LABELS.map(([cmd,label]) => {
    const roles = roleIdList(s.command_roles?.[cmd]);
    return "**" + label + "**  " + (roles.length ? roles.map(id => "<@&" + id + ">").join(", ") : "Default access");
  }).join("\n");
  addCardText(card, lines);
  card.addActionRowComponents(new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder().setCustomId("tyra_settings:permission_command").setPlaceholder("Choose a command")
      .addOptions(COMMAND_LABELS.map(([value,label]) => ({ label, value })))
  ));
  card.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("tyra_settings:clear_permissions").setLabel("Clear all roles").setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId("tyra_settings:home").setLabel("Back").setStyle(ButtonStyle.Secondary)
  ));
  return card;
}
function settingsRolePicker(command, s) {
  const label = COMMAND_LABELS.find(x => x[0] === command)?.[1] || command;
  const selected = roleIdList(s.command_roles?.[command]);
  const card = panelContainer("COMMAND ROLES", "**" + label + "**");
  addCardText(card, "**Allowed roles**  " + (selected.length ? selected.map(id => "<@&" + id + ">").join(", ") : "Everyone by default"));
  card.addActionRowComponents(new ActionRowBuilder().addComponents(
    new RoleSelectMenuBuilder().setCustomId("tyra_settings:role:" + command).setPlaceholder("Select all allowed roles").setMinValues(0).setMaxValues(25).setDefaultRoles(...selected)
  ));
  card.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("tyra_settings:clear_role:" + command).setLabel("Clear roles").setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId("tyra_settings:permissions").setLabel("Done").setStyle(ButtonStyle.Secondary)
  ));
  return card;
}
function generalSettingsModal(settings) {
  return new ModalBuilder().setCustomId("tyra_settings:modal_general").setTitle("General Tyra Settings").addComponents(
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("group_id").setLabel("Roblox group ID").setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(30).setValue(String(settings.group_id || ""))),
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("place_id").setLabel("Roblox game Place ID").setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(30).setValue(String(settings.place_id || ""))),
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("weekly_minutes").setLabel("Weekly requirement (minutes)").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(5).setValue(String(settings.weekly_minutes ?? 60))),
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("weekly_messages").setLabel("Weekly Discord messages (0 = disabled)").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(6).setValue(String(settings.weekly_messages || 0)))
  );
}
async function handleSettingsInteraction(i) {
  if (!i.customId?.startsWith("tyra_settings:")) return;
  if (!i.guildId) return i.reply({ components: [makeCard("Server Only", "Use this panel inside a Discord server.")], flags: v2Flags(true) });
  if (!canManage(i)) return i.reply({ components: [makeCard("Access Restricted", "Only server administrators or members with Manage Server can change settings.")], flags: v2Flags(true) });
  const s = getSettings(i.guildId);
  const action = i.customId.slice("tyra_settings:".length);
  if (action === "home") return i.update({ components: [settingsDashboard(i.guild, s)] });
  if (action === "general") return i.update({ components: [settingsGeneral(i.guild, s)] });
  if (action === "channels") return i.update({ components: [settingsChannels(i.guild, s)] });
  if (action === "permissions") return i.update({ components: [settingsPermissions(i.guild, s)] });
  if (action === "developer") return i.update({ components: [settingsDeveloper(s)] });
  if (action === "teams") return i.update({ components: [settingsTeams(s)] });
  if (action === "team_create") return i.showModal(teamCreateModal());
  if (action === "modal_team_create" && i.isModalSubmit()) {
    const name = i.fields.getTextInputValue("team_name").trim();
    if (!name) return i.reply({ components: [makeCard("Invalid team name", "Enter a team name.")], flags: v2Flags(true) });
    s.teams ||= [];
    if (s.teams.some(team => team.name.toLowerCase() === name.toLowerCase())) {
      return i.reply({ components: [makeCard("Team already exists", "Choose a different name.")], flags: v2Flags(true) });
    }
    if (s.teams.length >= 25) return i.reply({ components: [makeCard("Team limit reached", "A server can have up to 25 teams right now.")], flags: v2Flags(true) });
    const team = { id: crypto.randomUUID(), name, role_ids: [], requirements: [] };
    s.teams.push(team);
    await save();
    return i.update({ components: [settingsTeams(s, team.id)] });
  }
  if (action === "team_select" && i.isStringSelectMenu()) return i.update({ components: [settingsTeams(s, i.values[0])] });
  if (action.startsWith("team_requirements:")) {
    const team = (s.teams || []).find(item => item.id === action.slice("team_requirements:".length));
    if (!team) return i.reply({ components: [makeCard("Team not found", "Reopen Teams settings and try again.")], flags: v2Flags(true) });
    return i.showModal(teamRequirementsModal(team));
  }
  if (action.startsWith("modal_team_requirements:") && i.isModalSubmit()) {
    const teamId = action.slice("modal_team_requirements:".length);
    const team = (s.teams || []).find(item => item.id === teamId);
    if (!team) return i.reply({ components: [makeCard("Team not found", "Reopen Teams settings and try again.")], flags: v2Flags(true) });
    const metric1 = normalizeRequirementMetric(i.fields.getTextInputValue("metric_1"));
    const metric2 = normalizeRequirementMetric(i.fields.getTextInputValue("metric_2"));
    const amount1 = Number(i.fields.getTextInputValue("amount_1").trim());
    const amount2 = Number(i.fields.getTextInputValue("amount_2").trim());
    const validMetrics = ["minutes", "sessions", "messages"];
    if (!validMetrics.includes(metric1) || !validMetrics.includes(metric2)) return i.reply({ components: [makeCard("Invalid requirement type", "Use Sessions, Minutes Ingame, or Discord Messages for each requirement.")], flags: v2Flags(true) });
    if (![amount1, amount2].every(value => Number.isInteger(value) && value >= 0 && value <= 100000)) return i.reply({ components: [makeCard("Invalid requirement amount", "Enter a whole number from 0 to 100,000. Use 0 to disable a requirement.")], flags: v2Flags(true) });
    if (amount1 > 0 && amount2 > 0 && metric1 === metric2) return i.reply({ components: [makeCard("Duplicate requirement", "Choose two different requirement types.")], flags: v2Flags(true) });
    team.requirements = [{ metric: metric1, amount: amount1 }, { metric: metric2, amount: amount2 }];
    await save();
    return i.update({ components: [settingsTeams(s, teamId)] });
  }
  if (action.startsWith("team_roles:") && i.isRoleSelectMenu()) {
    const teamId = action.slice("team_roles:".length);
    const team = (s.teams || []).find(item => item.id === teamId);
    if (!team) return i.reply({ components: [makeCard("Team not found", "Reopen Teams settings and try again.")], flags: v2Flags(true) });
    for (const other of s.teams) if (other.id !== teamId) other.role_ids = (other.role_ids || []).filter(id => !i.values.includes(id));
    team.role_ids = [...new Set(i.values)];
    await save();
    return i.update({ components: [settingsTeams(s, teamId)] });
  }
  if (action.startsWith("team_delete:")) {
    const teamId = action.slice("team_delete:".length);
    s.teams = (s.teams || []).filter(team => team.id !== teamId);
    await save();
    return i.update({ components: [settingsTeams(s)] });
  }
  if (action === "bloxlink") return i.update({ components: [settingsBloxlink(s)] });
  if (action === "roblox") return i.update({ components: [settingsRoblox(s)] });
  if (action === "generate_script") {
    const script = buildRobloxServerScript();
    return i.reply({ components: [makeCard("Roblox Server Script", "Copy the full script below into a Script in ServerScriptService. Replace the HTTPS endpoint when your secure API address is ready.\n\n```lua\n" + script + "\n```\n\nAdd your game key in Roblox Creator Hub as TYRA_GAME_KEY and enable HTTP Requests.")], flags: v2Flags(true), allowedMentions: { parse: [] } });
  }
  if (action === "game_key") {
    const secret = crypto.randomBytes(32).toString("base64url");
    s.roblox_api_secret_hash = crypto.createHash("sha256").update(secret).digest("hex");
    await save();
    return i.reply({ components: [makeCard("Game Key Generated", "Copy this into Roblox Creator Hub as a Secret named TYRA_GAME_KEY. It is only shown once.\n\n" + secret + "\n\nEndpoint: HTTPS address not configured yet. Do not paste the current HTTP address into Roblox; Roblox requires HTTPS.")], flags: v2Flags(true) });
  }
  if (action === "load_group_ranks") {
    await i.deferUpdate();
    try {
      const roles = await fetchRobloxGroupRoles(s.group_id);
      await i.editReply({ components: [settingsRoblox(s, roles)] });
    } catch (error) {
      await i.followUp({ components: [makeCard("Could not load ranks", error.message)], flags: v2Flags(true) }).catch(() => {});
    }
    return;
  }
  if (action === "minimum_group_rank" && i.isStringSelectMenu()) {
    const selectedRank = Number(i.values[0]);
    if (!Number.isInteger(selectedRank) || selectedRank < 0 || selectedRank > 255) {
      return i.reply({ components: [makeCard("Invalid rank", "Choose a rank from your Roblox group.")], flags: v2Flags(true) });
    }
    const roles = await fetchRobloxGroupRoles(s.group_id).catch(() => []);
    const selected = roles.find(role => Number(role.rank) === selectedRank);
    s.min_group_rank = selectedRank;
    s.min_group_rank_name = selected?.name || ("Rank " + selectedRank);
    delete s.activity_role_ids;
    await save();
    return i.update({ components: [settingsRoblox(s)] });
  }
  if (action === "bloxlink_key") return i.showModal(bloxlinkKeyModal());
  if (action === "modal_bloxlink_key" && i.isModalSubmit()) {
    const key = i.fields.getTextInputValue("api_key").trim();
    if (key.length < 8) return i.reply({ components: [makeCard("Invalid API key", "That key looks too short. Check it in the Bloxlink developer portal.")], flags: v2Flags(true) });
    s.bloxlink_key = key;
    s.bloxlink_sync_status = "API key saved · not tested yet";
    await save();
    return i.update({ components: [settingsBloxlink(s)] });
  }
  if (action === "bloxlink_remove") {
    delete s.bloxlink_key;
    s.bloxlink_sync_status = "API key removed";
    await save();
    return i.update({ components: [settingsBloxlink(s)] });
  }
  if (action === "bloxlink_refresh") {
    return settingsBloxlinkRefresh(i, s);
  }
  if (action === "edit_general") return i.showModal(generalSettingsModal(s));
  if (action === "modal_general" && i.isModalSubmit()) {
    const groupId = i.fields.getTextInputValue("group_id").trim();
    const placeId = i.fields.getTextInputValue("place_id").trim();
    const weekly = Number(i.fields.getTextInputValue("weekly_minutes").trim());
    const weeklyMessages = Number(i.fields.getTextInputValue("weekly_messages").trim());
    if (groupId && !/^\d+$/.test(groupId)) return i.reply({ components: [makeCard("Invalid Group ID", "Enter a numeric Roblox group ID.")], flags: v2Flags(true) });
    if (placeId && !/^\d+$/.test(placeId)) return i.reply({ components: [makeCard("Invalid Place ID", "Enter a numeric Roblox Place ID.")], flags: v2Flags(true) });
    if (!Number.isInteger(weekly) || weekly < 0 || weekly > 10080) return i.reply({ components: [makeCard("Invalid Requirement", "Weekly minutes must be between 0 and 10,080.")], flags: v2Flags(true) });
    if (!Number.isInteger(weeklyMessages) || weeklyMessages < 0 || weeklyMessages > 100000) return i.reply({ components: [makeCard("Invalid Message Requirement", "Weekly messages must be between 0 and 100,000. Use 0 to disable message tracking.")], flags: v2Flags(true) });
    if (groupId && groupId !== String(s.group_id || "")) {
      s.group_id = groupId;
      s.min_group_rank = null;
      s.min_group_rank_name = null;
      delete s.activity_role_ids;
    }
    if (placeId) s.place_id = placeId;
    s.weekly_minutes = weekly;
    s.weekly_messages = weeklyMessages;
    await save();
    return i.update({ components: [settingsGeneral(i.guild, s)] });
  }
  if (action === "permission_command" && i.isStringSelectMenu()) return i.update({ components: [settingsRolePicker(i.values[0], s)] });
  if (action.startsWith("role:") && i.isRoleSelectMenu()) {
    const command = action.slice(5);
    s.command_roles ||= {};
    s.command_roles[command] = [...i.values];
    await save();
    return i.update({ components: [settingsRolePicker(command, s)] });
  }
  if (action.startsWith("clear_role:")) {
    const command = action.slice(11);
    s.command_roles ||= {};
    delete s.command_roles[command];
    await save();
    return i.update({ components: [settingsPermissions(i.guild, s)] });
  }
  if (action === "clear_permissions") {
    s.command_roles = {};
    await save();
    return i.update({ components: [settingsPermissions(i.guild, s)] });
  }
  if (action === "log_channel" && i.isChannelSelectMenu()) {
    s.log_channel_id = i.values[0];
    await save();
    return i.update({ components: [settingsChannels(i.guild, s)] });
  }
  if (action === "leaderboard_channel" && i.isChannelSelectMenu()) {
    s.leaderboard_channel_id = i.values[0];
    await save();
    return i.update({ components: [settingsChannels(i.guild, s)] });
  }
  if (action === "admin_roles" && i.isRoleSelectMenu()) {
    const previousRoles = roleIdList(s.admin_role_ids || s.admin_role_id);
    s.admin_role_ids = [...i.values];
    delete s.admin_role_id;
    const channel = s.log_channel_id ? await i.guild.channels.fetch(s.log_channel_id).catch(() => null) : null;
    if (channel?.type === ChannelType.GuildText) {
      await channel.permissionOverwrites.edit(i.guild.id, { ViewChannel: false }).catch(() => {});
      for (const roleId of previousRoles) {
        if (!s.admin_role_ids.includes(roleId)) await channel.permissionOverwrites.delete(roleId).catch(() => {});
      }
      for (const roleId of s.admin_role_ids) await channel.permissionOverwrites.edit(roleId, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true }).catch(() => {});
    }
    await save();
    return i.update({ components: [settingsChannels(i.guild, s)] });
  }
  if (action === "create_logs") {
    if (!i.guild.members.me?.permissions.has(PermissionFlagsBits.ManageChannels)) {
      return i.reply({ components: [makeCard("Missing Bot Permission", "Tyra needs **Manage Channels** permission to create the private log channel.")], flags: v2Flags(true) });
    }
    let channel = i.guild.channels.cache.find(ch => ch.type === ChannelType.GuildText && ch.name === "tyra-logs");
    if (!channel) {
      const overwrites = [
        { id: i.guild.id, deny: [PermissionFlagsBits.ViewChannel] },
        { id: client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.ReadMessageHistory] }
      ];
      for (const roleId of roleIdList(s.admin_role_ids || s.admin_role_id)) overwrites.push({ id: roleId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] });
      channel = await i.guild.channels.create({ name: "tyra-logs", type: ChannelType.GuildText, topic: "Private activity logs from Tyra.", permissionOverwrites: overwrites, reason: "Create Tyra private activity log channel" });
    }
    s.log_channel_id = channel.id;
    await save();
    return i.update({ components: [settingsChannels(i.guild, s)] });
  }
}

async function findStaffDiscordMember(guildId, robloxUserId) {
  const entry = Object.entries(store().links || {}).find(([key, link]) => key.startsWith(guildId + ":") && String(link.roblox_user_id || "") === String(robloxUserId));
  if (!entry) return null;
  const settings = getSettings(guildId);
  const minimumRank = Number(settings.min_group_rank);
  if (settings.min_group_rank === null || settings.min_group_rank === undefined || !Number.isInteger(minimumRank)) return null;
  const link = entry[1];
  if (String(link.rank_group_id || "") !== String(settings.group_id || "")) return null;
  const memberRank = Number(link.rank);
  if (!Number.isInteger(memberRank) || memberRank < minimumRank) return null;
  return { discordUserId: entry[0].slice(guildId.length + 1) };
}
function apiJson(res, status, body) { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(body)); }
async function handleRobloxHttp(req, res) {
  const url = new URL(req.url, "http://localhost");
  if (req.method === "GET" && url.pathname === "/health") return apiJson(res, 200, { ok: true, service: "tyra" });
  if (req.method !== "POST" || url.pathname !== "/api/roblox/activity") return apiJson(res, 404, { error: "not_found" });
  let raw = ""; for await (const chunk of req) { raw += chunk; if (raw.length > 8192) return apiJson(res, 413, { error: "payload_too_large" }); }
  let body; try { body = JSON.parse(raw || "{}"); } catch { return apiJson(res, 400, { error: "invalid_json" }); }
  const key = req.headers["x-api-key"]; if (typeof key !== "string" || key.length < 32) return apiJson(res, 401, { error: "unauthorized" });
  const hash = crypto.createHash("sha256").update(key).digest("hex");
  const match = Object.entries(store().guilds || {}).find(([, cfg]) => { const saved = cfg.roblox_api_secret_hash; return typeof saved === "string" && /^[a-f0-9]{64}$/i.test(saved) && crypto.timingSafeEqual(Buffer.from(saved, "hex"), Buffer.from(hash, "hex")); });
  if (!match) return apiJson(res, 401, { error: "invalid_game_key" });
  const [guildId, settings] = match;
  if (settings.place_id && String(body.placeId || "") !== String(settings.place_id)) return apiJson(res, 403, { error: "wrong_place" });
  const robloxUserId = String(body.robloxUserId || ""); if (!/^\\d{1,20}$/.test(robloxUserId)) return apiJson(res, 400, { error: "invalid_roblox_user_id" });
  const staff = await findStaffDiscordMember(guildId, robloxUserId); if (!staff) return apiJson(res, 200, { ok: true, eligible: false });
  if (body.action === "check") return apiJson(res, 200, { ok: true, eligible: true });
  if (body.action !== "heartbeat") return apiJson(res, 400, { error: "invalid_action" });
  const seconds = Number(body.seconds); if (!Number.isInteger(seconds) || seconds < 1 || seconds > 90) return apiJson(res, 400, { error: "seconds_must_be_1_to_90" });
  store().sessions.push({ id: store().nextSessionId++, guildId, type: "roblox", createdAt: new Date().toISOString(), attendees: [{ userId: staff.discordUserId, minutes: seconds / 60, sessions: 0 }] });
  await save(); return apiJson(res, 200, { ok: true, eligible: true, recordedSeconds: seconds });
}
function startRobloxApi() {
  const server = http.createServer((req, res) => { handleRobloxHttp(req, res).catch(error => { console.error("Roblox API error:", error); if (!res.headersSent) apiJson(res, 500, { error: "internal_error" }); else res.destroy(); }); });
  server.listen(ROBLOX_API_PORT, "0.0.0.0", () => console.log("Tyra Roblox API listening on 0.0.0.0:" + ROBLOX_API_PORT));
}
async function postLeaderboards() {
  for (const [guildId, settings] of Object.entries(store().guilds)) {
    if (!settings.leaderboard_channel_id) continue;
    try {
      const rows = weeklyRows(guildId).slice(0, 10);
      const channel = await client.channels.fetch(settings.leaderboard_channel_id);
      if (channel?.isTextBased()) {
        const board = makeCard("Weekly Leaderboard", "Weekly activity standings.");
        addCardText(board, rows.length ? rows.map((r,n) => (n+1) + ". <@" + r.userId + "> — " + r.minutes + " min · " + r.sessions + " sessions" + (Number(settings.weekly_messages || 0) > 0 ? " · " + r.messages + " messages" : "")).join("\n") : "No activity logged.");
        await channel.send({ components: [board], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
      }
    } catch (e) { console.error("Leaderboard post failed for " + guildId, e); }
  }
}
client.on(Events.MessageCreate, message => {
  if (!message.guildId || message.author.bot || message.system || !message.inGuild()) return;
  const settings = getSettings(message.guildId);
  if (Number(settings.weekly_messages || 0) <= 0) return;
  store().message_counts ||= {};
  const key = messageWeekKey(message.guildId, message.author.id);
  store().message_counts[key] = Number(store().message_counts[key] || 0) + 1;
  unsavedMessageCount++;
  if (unsavedMessageCount >= 20) void flushMessageCounts();
});
setInterval(() => { void flushMessageCounts(); }, 30000);

client.once(Events.ClientReady, ready => {
  console.log("Tyra online as " + ready.user.tag);
  ready.user.setActivity("Roblox activity", { type: ActivityType.Watching });
});
client.on(Events.InteractionCreate, async i => {
  try {
    if (i.isChatInputCommand()) return await handle(i);
    if (i.isButton() || i.isStringSelectMenu() || i.isUserSelectMenu()) {
      if (await handleSessionInteraction(i)) return;
    }
    if (i.isButton() || i.isStringSelectMenu() || i.isUserSelectMenu() || i.isRoleSelectMenu() || i.isChannelSelectMenu() || i.isModalSubmit()) {
      return await handleSettingsInteraction(i);
    }
  } catch (e) {
    console.error("Interaction error:", e);
    const card = makeCard("Something Went Wrong", "Tyra could not complete that action. Check the host logs for details.");
    if (i.replied || i.deferred) await i.followUp({ components: [card], flags: v2Flags(true) }).catch(() => {});
    else await i.reply({ components: [card], flags: v2Flags(true) }).catch(() => {});
  }
});
async function start() {
  await connectDatabase();
  console.log("PostgreSQL storage is ready.");
  startRobloxApi();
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
  cron.schedule("0 3 * * *", async () => {
    for (const [guildId, settings] of Object.entries(store().guilds)) {
      if (!settings.bloxlink_key) continue;
      try {
        const guild = await client.guilds.fetch(guildId);
        const result = await syncBloxlinkGuild(guild, settings);
        console.log("Daily Bloxlink refresh for " + guildId + ": " + JSON.stringify(result));
      } catch (error) {
        settings.bloxlink_sync_status = "Refresh failed: " + error.message.slice(0, 160);
        await save().catch(() => {});
        console.error("Daily Bloxlink refresh failed for " + guildId + ":", error);
      }
    }
  }, { timezone: "America/New_York" });
  setTimeout(async () => {
    for (const [guildId, settings] of Object.entries(store().guilds)) {
      const lastSync = settings.bloxlink_last_sync ? new Date(settings.bloxlink_last_sync).getTime() : 0;
      if (!settings.bloxlink_key || Date.now() - lastSync < 24 * 60 * 60 * 1000) continue;
      try {
        const guild = await client.guilds.fetch(guildId);
        const result = await syncBloxlinkGuild(guild, settings);
        console.log("Catch-up Bloxlink refresh for " + guildId + ": " + JSON.stringify(result));
      } catch (error) {
        settings.bloxlink_sync_status = "Refresh failed: " + error.message.slice(0, 160);
        await save().catch(() => {});
        console.error("Catch-up Bloxlink refresh failed for " + guildId + ":", error);
      }
    }
  }, 15000);
}
start().catch(e => { console.error("Tyra startup failed:", e); process.exit(1); });
process.on("unhandledRejection", e => console.error("Unhandled rejection:", e));
process.on("SIGINT", async () => { await closeDatabase().catch(() => {}); process.exit(0); });
process.on("SIGTERM", async () => { await closeDatabase().catch(() => {}); process.exit(0); });
