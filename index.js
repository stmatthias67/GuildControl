require("dotenv").config();

process.on("unhandledRejection", (err) => {
  console.error(err);
  logCriticalError('unhandledRejection', err);
});
process.on("uncaughtException", (err) => {
  console.error(err);
  logCriticalError('uncaughtException', err);
});


const {
  Client,
  GatewayIntentBits,
  Collection,
  REST,
  Routes,
} = require("discord.js");

const mongoose = require("mongoose");
const dns = require("dns");
const fs = require("fs");
const path = require("path");

const { routeComponentInteraction } = require("./interactions/router");
const { initApplicationScheduler } = require("./utils/applicationScheduler");

const { initDuty } = require('./utils/duty');
const { initGate } = require('./utils/gate');
const { initLockdownTimer } = require('./utils/securityManager');
const { initStatsUpdater } = require('./utils/statsUpdater');
const { startWebhookServer } = require('./utils/webhookServer');
const { initEngagementScheduler } = require('./utils/engagement');
const { initGiveaways } = require('./utils/giveaways');
const { initPublicApi } = require('./utils/publicApi');
const { initNews } = require('./utils/news');
const { initRewards } = require('./utils/rewards');
const { initSocial } = require('./utils/social');
const { handleSlash, syncAllGuildCommands } = require('./utils/customCommands');
const { cleanupTempChannels } = require('./utils/tempVoice');
const { initPendingRoles } = require('./utils/welcome');
const { initHeartbeat } = require('./utils/heartbeat');
const { initRetention } = require('./utils/retention');
const { initScamList } = require('./utils/contentFilter');
const { initDailyStats } = require('./utils/dailyStats');
const { initWeeklyReport } = require('./utils/weeklyReport');
const { initInvites } = require('./utils/invites');
const { initReportSync } = require('./utils/reports');
const { initModeration } = require('./utils/moderation');
const { initTeamRequests } = require('./utils/teamRequests');
const { initTeam } = require('./utils/team');
const { initCalendar } = require('./utils/calendar');
const { initServerLog } = require('./utils/serverLog');
const { initTickets } = require('./utils/ticketManager');
const { patchRest, runInGuild, guildIdOf } = require('./utils/guildContext');
const { localizeCommand } = require('./utils/i18n');
require('./models/StatsConfig');

const { logCriticalError, logCatch } = require('./utils/errorLogger');
// ─────────────────────────────────────────────────────────────
// MongoDB verbinden
// ─────────────────────────────────────────────────────────────
// Unter Windows findet Node manchmal die DNS-Server nicht und fragt nur 127.0.0.1.
// Dann scheitert die mongodb+srv-Adresse mit „querySrv ECONNREFUSED“.
if (dns.getServers().every((server) => /^(127\.|\[?::1)/.test(server))) dns.setServers(['1.1.1.1', '8.8.8.8']);

mongoose
  .connect(process.env.MONGO_URI)
  .then(() => console.log("✅ MongoDB verbunden"))
  .catch((err) => {
    console.error("❌ Mongo Fehler:", err);
    logCriticalError('db-connection-failed', err);
  });

mongoose.connection.on("error", (err) => {
  console.error("🔴 DB ERROR", err);
  logCriticalError('db-connection-error', err);
});

mongoose.connection.on("connected", () => console.log("🟢 DB CONNECTED"));
mongoose.connection.on("disconnected", () => console.log("🟠 DB DISCONNECTED"));

// Models laden
require("./models/Ticket");
require("./models/TicketConfig");
require("./models/SecurityConfig");
require("./models/RankConfig");

require("./models/ApplicationConfig");
require("./models/Application");
require("./models/BlockedApplicant");

require("./models/VoiceConfig");
require("./models/SupportCase");

// ─────────────────────────────────────────────────────────────
// Client erstellen
// ─────────────────────────────────────────────────────────────
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildInvites, // Einladungs-Tracking
    GatewayIntentBits.GuildModeration, // Audit-Log für den Server-Schutz
    // Status der Mitglieder für die Belohnungen. Ohne „Presence Intent“ im Developer Portal scheitert damit die Anmeldung, deshalb freiwillig.
    ...(process.env.PRESENCE_INTENT === '1' ? [GatewayIntentBits.GuildPresences] : []),
  ],
});
patchRest(client); // Sprache und Embed-Farbe je Server

// ─────────────────────────────────────────────────────────────
// Commands laden
// ─────────────────────────────────────────────────────────────
client.commands = new Collection();
const commandsPath = path.join(__dirname, "commands");

if (fs.existsSync(commandsPath)) {
  const commandFiles = fs.readdirSync(commandsPath).filter((f) => f.endsWith(".js"));
  for (const file of commandFiles) {
    const command = require(path.join(commandsPath, file));
    if (!command?.data?.name || !command?.execute) {
      console.warn(`⚠️ ${file} hat keinen gültigen Command`);
      continue;
    }
    client.commands.set(command.data.name, command);
    console.log(`✅ [CMD] /${command.data.name} geladen`);
  }
}

// ─────────────────────────────────────────────────────────────
// Events laden
// ─────────────────────────────────────────────────────────────
const eventsPath = path.join(__dirname, "events");

if (fs.existsSync(eventsPath)) {
  const eventFiles = fs.readdirSync(eventsPath).filter((f) => f.endsWith(".js"));
  for (const file of eventFiles) {
    for (const event of [require(path.join(eventsPath, file))].flat()) { // eine Datei darf mehrere Events enthalten
      if (!event?.name || !event?.execute) {
        console.warn(`⚠️ ${file} ist kein gültiges Event`);
        continue;
      }
      const run = (...args) => runInGuild(guildIdOf(args), () => event.execute(...args, client));
      if (event.once) client.once(event.name, run);
      else client.on(event.name, run);
      console.log(`📡 [EVT] ${event.name} geladen`);
    }
  }
}

// ─────────────────────────────────────────────────────────────
// Ready Event
// ─────────────────────────────────────────────────────────────
client.once("ready", async () => {
  console.log(`🤖 Eingeloggt als ${client.user.tag}`);
  console.log(`📡 Verbunden mit ${client.guilds.cache.size} Server(n)`);

  try {
    const rest = new REST({ version: "10" }).setToken(process.env.TOKEN);
    const commandData = [...client.commands.values()].map((cmd) => localizeCommand(cmd.data.toJSON()));
    await rest.put(Routes.applicationCommands(client.user.id), { body: commandData });
    console.log(`✅ ${commandData.length} Slash Command(s) registriert`);
  } catch (err) {
    console.error("❌ Fehler beim Registrieren der Slash Commands:", err);
  }

  initApplicationScheduler(client);
  initStatsUpdater(client);
  startWebhookServer(client);
  initEngagementScheduler(client);
  initGiveaways(client);
  initNews(client);
  initPublicApi(client);
  initRewards(client);
  initSocial(client);
  initPendingRoles(client);
  initRetention();
  initScamList();
  initDailyStats();
  initWeeklyReport(client);
  initReportSync(client);
  initModeration(client);
  initTeamRequests(client);
  initDuty(client);
  initGate(client);
  initLockdownTimer(client);
  initTeam(client);
  initCalendar(client);
  initServerLog(client);
  initTickets(client).catch((err) => logCriticalError('tickets.init', err));
  initHeartbeat(client).catch((err) => logCriticalError('heartbeat.init', err));
  initInvites(client).catch((err) => logCriticalError('invites.init', err));
  cleanupTempChannels(client).catch((err) => logCriticalError('tempVoice.cleanup', err));
  syncAllGuildCommands(client).catch((err) => logCriticalError('customCommands.syncAll', err));
});

// ─────────────────────────────────────────────────────────────
// Interaction Handler
// ─────────────────────────────────────────────────────────────
client.on("interactionCreate", (interaction) => runInGuild(interaction.guildId, () => handleInteraction(interaction)));

async function handleInteraction(interaction) {
  if (interaction.isAutocomplete()) {
    await client.commands.get(interaction.commandName)?.autocomplete?.(interaction).catch(logCatch('autocomplete'));
    return;
  }

  // ── Slash Commands ──────────────────────────────────────────────────────────
  if (interaction.isCommand()) { // auch „Nachricht melden“ im Rechtsklick-Menü
    console.log("➡️ Command bekommen:", interaction.commandName);
    const command = client.commands.get(interaction.commandName);
    try {
      // Unbekannt = eigener Slash-Command aus dem Dashboard
      await (command ? command.execute(interaction) : handleSlash(interaction));
    } catch (err) {
      console.error(`❌ Fehler bei /${interaction.commandName}:`, err);
      try {
        if (!interaction.replied && !interaction.deferred) {
          await interaction.reply({ content: "❌ Ein Fehler ist aufgetreten.", ephemeral: true });
        } else {
          await interaction.followUp({ content: "❌ Ein Fehler ist aufgetreten.", ephemeral: true });
        }
      } catch (e) {
        console.error("❌ Fehler beim Error Reply:", e);
      }
    }
    return;
  }

  // ── Buttons / Menus / Modals: zentral über den Router ─────────────────────
  if (
    interaction.isButton() ||
    interaction.isStringSelectMenu() ||
    interaction.isRoleSelectMenu() ||
    interaction.isChannelSelectMenu() ||
    interaction.isModalSubmit()
  ) {
    await routeComponentInteraction(interaction, client);
  }
}

// ─────────────────────────────────────────────────────────────
// Login
// ─────────────────────────────────────────────────────────────
client.login(process.env.TOKEN).catch((err) => console.error("❌ Discord-Login fehlgeschlagen:", err));