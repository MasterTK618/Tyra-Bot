const fs = require("node:fs");
const path = require("node:path");

const DATA_DIR = path.join(__dirname, "..", "data");
const DATA_FILE = path.join(DATA_DIR, "tyra-data.json");
const emptyData = () => ({ guilds: {}, sessions: [], links: {}, excuses: [], nextSessionId: 1 });
let data;

async function connectDatabase() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DATA_FILE)) {
    data = emptyData();
    save();
  } else {
    try {
      data = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    } catch (error) {
      throw new Error("Could not read data/tyra-data.json. The file may contain invalid JSON: " + error.message);
    }
    data.guilds ||= {};
    data.sessions ||= [];
    data.links ||= {};
    data.excuses ||= [];
    data.nextSessionId ||= 1;
  }
  return data;
}
function save() {
  if (!data) throw new Error("Tyra data store is not initialized.");
  const temp = DATA_FILE + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(data, null, 2));
  fs.renameSync(temp, DATA_FILE);
}
function store() {
  if (!data) throw new Error("Tyra data store is not initialized.");
  return data;
}
module.exports = { connectDatabase, store, save };
