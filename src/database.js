const mysql = require("mysql2/promise");
let pool;

async function connectDatabase() {
  const required = ["MYSQL_HOST", "MYSQL_USER", "MYSQL_DATABASE"];
  const missing = required.filter(k => !process.env[k]);
  if (missing.length) throw new Error("Missing database variables: " + missing.join(", "));
  pool = mysql.createPool({
    host: process.env.MYSQL_HOST,
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER,
    password: process.env.MYSQL_PASSWORD || "",
    database: process.env.MYSQL_DATABASE,
    waitForConnections: true,
    connectionLimit: 10,
    charset: "utf8mb4"
  });
  await pool.query("SELECT 1");
  await pool.query(`CREATE TABLE IF NOT EXISTS guild_settings (
    guild_id VARCHAR(20) PRIMARY KEY, group_id VARCHAR(32) NULL,
    log_channel_id VARCHAR(20) NULL, leaderboard_channel_id VARCHAR(20) NULL,
    admin_role_id VARCHAR(20) NULL, weekly_minutes INT NOT NULL DEFAULT 60,
    timezone VARCHAR(64) NOT NULL DEFAULT 'America/New_York'
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS roblox_links (
    guild_id VARCHAR(20) NOT NULL, discord_user_id VARCHAR(20) NOT NULL,
    roblox_user_id VARCHAR(32) NULL, roblox_username VARCHAR(64) NULL,
    PRIMARY KEY (guild_id, discord_user_id)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS activity_sessions (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, guild_id VARCHAR(20) NOT NULL,
    logged_by VARCHAR(20) NOT NULL, minutes INT NOT NULL, note VARCHAR(500) NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_sessions_guild_date (guild_id, created_at)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS session_attendees (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, guild_id VARCHAR(20) NOT NULL,
    session_id BIGINT UNSIGNED NOT NULL, discord_user_id VARCHAR(20) NOT NULL,
    minutes INT NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_attendee_guild_user (guild_id, discord_user_id),
    CONSTRAINT fk_attendee_session FOREIGN KEY (session_id)
      REFERENCES activity_sessions(id) ON DELETE CASCADE
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS excuses (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, guild_id VARCHAR(20) NOT NULL,
    discord_user_id VARCHAR(20) NOT NULL, start_date DATE NOT NULL,
    end_date DATE NOT NULL, reason VARCHAR(500) NULL, created_by VARCHAR(20) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_excuse_guild_user_dates (guild_id, discord_user_id, start_date, end_date)
  )`);
  return pool;
}
function db() {
  if (!pool) throw new Error("Database is not connected.");
  return pool;
}
module.exports = { connectDatabase, db };
