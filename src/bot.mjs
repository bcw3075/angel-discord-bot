/* The Discord side: logging in, the /angel commands, typed questions, sessions per server, the daily spending cap,
   and leaving when the voice channel empties. The services (Claude, AoN, Deepgram) are built in services.mjs and
   passed in; so is the voice class, so tests can stand in for Discord. */
import fs from "node:fs";
import path from "node:path";
import { Client, GatewayIntentBits, Events, MessageFlags, PermissionFlagsBits, Partials, ActionRowBuilder, StringSelectMenuBuilder } from "discord.js";
import { angelCommand, typedQuestion } from "./commands.mjs";
import { VoiceLink } from "./voice.mjs";
import { Session, summaryText, LISTEN_ONLY_REPLY } from "./session.mjs";
import { Transcript, folderName } from "./transcript.mjs";
import { feedFor } from "./sitefeed.mjs";
import { liveFeedFor } from "./livefeed.mjs";
import { Quick } from "./quick.mjs";
import { typedAnswer, shortQuestion } from "./answer.mjs";
import { isStopRequest } from "./wake.mjs";
import { readSpeakers, writeSpeakers, readText, DATA_DIR, LOCAL_FILES } from "./config.mjs";
import { loadTables, pickTable, tableChoices, namedBy, onServer, pinServers, describeTable, shownName, TABLES_DIR } from "./tables.mjs";
import { inviteUrl } from "./setup.mjs";
import { Outbox, placesOf } from "./outbox.mjs";
import { ModelWatch } from "./newer.mjs";
import { DirectReplies, readPins, pinContact } from "./dm.mjs";

const EPHEMERAL = { flags: MessageFlags.Ephemeral };
/* the list a plain /angel join offers where a server has more than one table (the owner, 2026-12-14) */
export const PICK_TABLE_ID = "angel-join-table";

/* The list itself: this server's tables, the channel's usual one first and marked. Built from plain objects through
   discord.js's builders, so a stand-in test can read it back with toJSON(). */
export function tablePicker(choices, usual) {
  const first = usual ? [...choices.filter(c => c.value === usual), ...choices.filter(c => c.value !== usual)] : choices;
  const menu = new StringSelectMenuBuilder().setCustomId(PICK_TABLE_ID).setPlaceholder("Pick this game's table")
    .addOptions(first.map(c => ({ label: c.name.slice(0, 100), value: c.value, ...(c.value === usual ? { description: "this channel's usual table" } : {}) })));
  return {
    content: "Which game is this? Pick its table and I'll join your voice channel for it.",
    components: [new ActionRowBuilder().addComponents(menu)],
    ...EPHEMERAL,
  };
}

/* The pick's interaction, shaped for join(): the list's message becomes "Picked ..." and join's own replies go out
   as follow-ups, so the table still sees the public "I'm in ..." notice. A follow-up is changed through the
   interaction (editReply with its message), never the channel, which may be one she can't read (review 21). */
export function afterPick(i) {
  let sent = null;
  return Object.assign(Object.create(i), {
    reply: async r => (sent = await i.followUp(r)),
    deferReply: async () => {},
    editReply: async r => {
      const body = typeof r === "string" ? { content: r } : r;
      if (sent) return i.editReply({ ...body, message: sent });
      sent = await i.followUp(body);
      return sent;
    },
  });
}
/* what someone who is neither the GM nor her owner is told (security note ABS-5) */
export const CONTROL_ONLY = {
  join: "Only the GM or my owner can start a session at this table.",
  leave: "Only the GM or my owner can end the session. Everyone can still ask me things, and say \"Angel, stop\" to cut me off.",
  ask: "With no game session running, only the GM or my owner can ask me. Ask me during the game!",
};
const NO_PINGS = { allowedMentions: { parse: [], repliedUser: false } };

/* Discord refuses a privileged intent that isn't switched on in the Developer Portal with close code 4014, and
   client.login rejects with @discordjs/ws's Error("Used disallowed intents"). discord.js also has a
   "DisallowedIntents" error code, kept here in case a later version reports it that way. */
export function isIntentRefusal(e) {
  return e?.code === "DisallowedIntents" || e?.code === 4014 || /disallowed intents|privileged intent/i.test(String(e?.message ?? ""));
}

const today = () => { const d = new Date(), p = n => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };

/* "Angel · Sat, Nov 14" */
export function threadName(at = Date.now()) {
  return `Angel · ${new Date(at).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}`;
}

export class AngelBot {
  constructor({ cfg, log, services, dataDir = DATA_DIR, speakersFile = LOCAL_FILES.speakers, tablesDir = TABLES_DIR, VoiceLinkClass = VoiceLink, fetchImpl = fetch, readFile = undefined }) {
    /* the live names sent to a table's site (0.2.1): its calls and the key file's read, passed in for the tests */
    this.fetchImpl = fetchImpl;
    this.readFile = readFile;
    /* each game's live names still being cleared from an earlier session: a new session for that game waits for it, so
       the old clear can't wipe the new names, and shutting down waits a little for them (review 15) */
    this.feedEnds = new Map();
    this.lateCosts = new Map(); /* an ended session's paid calls still out → books what has come in so far */
    this.liveFeedFor = liveFeedFor; /* the tests put their own here */
    Object.assign(this, { cfg, log, services, dataDir, speakersFile, tablesDir, VoiceLinkClass });
    this.warnedTables = new Set();
    this.sessions = new Map(); /* guildId → { session, voiceChannelId, textChannel, emptyTimer } */
    this.updating = false;     /* an update is in and she is about to start again */
    this.joining = new Set();  /* guildIds with a /angel join still connecting */
    /* files that exist but can't be read are never taken as empty without a word (code review CR-7): each is kept
       aside as <name>.bad, logged, and told to the owner once she is logged in */
    this.fileProblems = [];
    const kept = new Set(); /* damaged files copied aside: only those may be written over */
    const damaged = (file, what) => e => {
      let keptNote = "";
      try { fs.copyFileSync(file, `${file}.bad`); kept.add(file); keptNote = ` A copy is kept as ${path.basename(file)}.bad.`; } catch { /* the log line still says it */ }

      const text = `${path.basename(file)} can't be read (${e.message}): ${what}.${keptNote}`;
      this.log.error(text);
      this.fileProblems.push(text);
    };
    this.optoutFile = path.join(dataDir, "optout.json");
    /* a damaged opt-out list fails closed: who opted out is unknown, so no session starts until the owner fixes it,
       and the file is never written over (review of 0.2.2: transcribing everyone would break the one promise a
       player has) */
    this.optoutDamaged = false;
    const optout = readJson(this.optoutFile, [], e => { this.optoutDamaged = true; damaged(this.optoutFile, "who opted out of being transcribed is unknown, so I won't start a session until it's fixed (delete it to start with no opt-outs)")(e); });
    this.optout = new Set(Array.isArray(optout) ? optout.filter(x => typeof x === "string") : []);
    this.spendFile = path.join(dataDir, "spend.json");
    let ledgerDamaged = false;
    this.ledger = readJson(this.spendFile, {}, e => { ledgerDamaged = true; damaged(this.spendFile, "today counts as already at the daily cap (fail closed) until tomorrow or until it's fixed")(e); });
    if (!this.ledger || typeof this.ledger !== "object" || Array.isArray(this.ledger)) this.ledger = {};
    /* a damaged ledger: the day's spending is unknown, so the day counts as spent (code review CR-7) */
    /* written over only once a copy is kept aside; otherwise left for the owner, and today's total is kept in memory */
    if (ledgerDamaged) {
      this.ledger = { day: today(), dollars: Number(cfg.maxDailyDollars) || 0, damaged: true };
      if (kept.has(this.spendFile)) writeJson(this.spendFile, this.ledger); else this.keepLedgerFile = true;
    }
    /* live sessions' totals are written every minute; a process that died with sessions running left them there:
       they count for the day they were written */
    if (this.ledger.live && typeof this.ledger.live === "object") {
      if (this.ledger.day === today()) this.ledger.dollars = (this.ledger.dollars ?? 0) + Object.values(this.ledger.live).reduce((a, b) => a + (Number(b) || 0), 0);
      delete this.ledger.live;
      writeJson(this.spendFile, this.ledger);
    }
    this.bookTimer = setInterval(() => this.bookLive(), 60000);
    this.bookTimer.unref?.();
  }

  /* write the live sessions' running totals, so a crash or a closed window can't reset the day's cap */
  bookLive() {
    const live = {};
    for (const [id, s] of this.sessions) live[id] = s.session.spent();
    this.ledgerToday();
    if (Object.keys(live).length) this.ledger.live = live; else delete this.ledger.live;
    this.saveLedger();
  }

  async start() {
    /* DirectMessages (0.2.0): replies to the outbox's messages, answered by DirectReplies (src/dm.mjs) */
    const base = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates, GatewayIntentBits.GuildMessages, GatewayIntentBits.DirectMessages];
    try {
      await this.login([...base, GatewayIntentBits.MessageContent]);
      this.contentIntent = true;
    } catch (e) {
      if (!isIntentRefusal(e)) throw e;
      this.log.warn('The Message Content intent is off in the Discord Developer Portal, so typed "Angel, ..." messages won\'t be seen. @Angel and /angel ask still work. Turn it on under Bot → Privileged Gateway Intents and restart.');
      await this.login(base);
      this.contentIntent = false;
    }
  }

  async login(intents) {
    /* a direct-message channel isn't cached before its first message: without the Channel partial none arrives */
    /* nobody is pinged by anything she posts or edits unless that call names them itself: an edit given a plain
       string falls back to the client's setting (security note ABS-8; there was none, so edits could ping) */
    const client = new Client(clientOptions(intents));
    client.once(Events.ClientReady, c => this.onReady(c).catch(e => this.log.error(e)));
    /* invited to another table's server while running (0.2.0): /angel is set up there at once */
    client.on(Events.GuildCreate, g => this.onNewServer(g).catch(e => this.log.error(e)));
    client.on(Events.InteractionCreate, i => this.onInteraction(i).catch(e => this.log.error(e)));
    client.on(Events.MessageCreate, m => this.onMessage(m).catch(e => this.log.error(e)));
    client.on(Events.VoiceStateUpdate, (o, n) => this.onVoiceState(o, n));
    client.on(Events.Error, e => this.log.warn(`Discord: ${e.message}`));
    try { await client.login(this.cfg.discordToken); }
    catch (e) { client.destroy(); throw e; }
    this.client = client;
  }

  async onReady(client) {
    /* the ready event can come before login() has set this.client: the owner lookup and the public-bot note below need it
       (review of 0.2.3) */
    this.readyClient = client;
    const guilds = [...client.guilds.cache.values()];
    this.log.info(`Logged in as ${client.user.tag} in ${guilds.length} server${guilds.length === 1 ? "" : "s"}: ${guilds.map(g => g.name).join(", ") || "none yet"}`);
    /* a server named by name becomes its id now, when exactly one server she is in has that name */
    pinServers(this.tables(), guilds, this.log);
    /* who owns the bot, asked now so the first /angel join or status doesn't wait for it (review 13) */
    /* and whether anyone with her invite link can add her (security note ABS-3; Rhea, 2026-12-14: "she can only work
       on a server she is invited to"): a public bot can be invited by anyone, so the owner is told */
    this.botOwner().then(() => {
      if (this.appPublic !== true) return;
      const text = "My Discord application is set to Public Bot, so anyone with my invite link can add me to their server. Turn off \"Public Bot\" on the Bot page of the Discord Developer Portal so only you can invite me.";
      this.log.warn(text);
      return this.sendOut({ to: "owner", text: `⚠️ ${text}` }).catch(e => this.log.warn(`couldn't tell the owner the bot is public: ${e.message}`));
    }).catch(() => {});
    const tables = this.tables();
    if (!tables.legacy) {
      for (const t of tables.list) {
        const g = guilds.find(x => onServer(t, x));
        this.log.info(`table ${t.name}: ${describeTable(t)}${g ? ` (${g.name})` : " (not in that server yet: it needs inviting)"}`);
      }
      if (this.cfg.guildId) this.log.info("guildId in config.json isn't used while there are tables: each table's table.json names its server");
      /* for a table on someone else's server: the link that adds her there with only the permissions she uses */
      this.log.info(`to invite me to another table's server: ${inviteUrl(client.user.id)}`);
    }
    const mine = guilds.filter(g => this.serves(g));
    if (tables.legacy && this.cfg.guildId && !mine.length) this.log.warn(`guildId in config.json (${this.cfg.guildId}) is none of the servers I'm in, so /angel is registered nowhere. Fix it or leave it empty ("").`);
    if (!tables.legacy && !mine.length) this.log.warn("none of the tables in tables/ is on a server I'm in, so /angel is registered nowhere");
    for (const g of mine) await this.register(g);
    this.startOutbox(client, guilds);
    this.startModelWatch();
    for (const text of this.fileProblems.splice(0)) this.sendOut({ to: "owner", text: `⚠️ ${text}` }).catch(e => this.log.warn(`couldn't tell the owner about a damaged file: ${e.message}`));
  }

  /* a newer Claude model than the ones she uses is told to the owner, never switched to (src/newer.mjs); not while a
     session runs */
  startModelWatch() {
    if (this.cfg.newerModels === false || this.modelWatch) return;
    this.modelWatch = new ModelWatch({
      key: this.cfg.anthropicApiKey, uses: () => [this.cfg.answerModel, this.cfg.gateModel], who: "I'm",
      tell: text => this.sendOut({ to: "owner", text }), file: path.join(this.dataDir, "models-told.json"),
      log: text => this.log.info(text), fetchImpl: this.fetchImpl, busy: () => this.sessions.size > 0 || this.joining.size > 0,
    });
    this.modelWatch.start();
  }

  /* approved messages from a Claude chat (src/outbox.mjs); data/places.json tells that chat where she can post */
  startOutbox(client, guilds) {
    if (this.cfg.outbox === false || this.outbox) return;
    this.readyClient = client; /* the ready event can come before login() has set this.client */
    const me = client?.user ?? null;
    const canPost = (c, user) => { try { return !!c.permissionsFor?.(user)?.has?.([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]); } catch { return false; } };
    writeJson(path.join(this.dataDir, "places.json"), { written: new Date().toISOString(), servers: placesOf(guilds, me, canPost) }, e => this.log.warn(`couldn't write places.json: ${e.message}`));
    this.outbox = new Outbox({ dir: path.join(this.dataDir, "outbox"), contactsFile: path.join(this.dataDir, "contacts.json"), log: this.log, send: m => this.sendOut(m) });
    this.outbox.start();
  }

  /* someone by their (unique) Discord username, searched on the servers she is in */
  async findUser(username) {
    const want = String(username).toLowerCase();
    const c = this.client ?? this.readyClient;
    for (const g of c?.guilds?.cache?.values?.() ?? []) {
      const found = await g.members.search({ query: want, limit: 100 }) /* a prefix search: room for many names that start the same (review 10) */.catch(e => { this.log.warn(`couldn't search ${g.name} for ${want}: ${e.message}`); return null; });
      const m = [...(found?.values?.() ?? [])].find(x => x.user?.username?.toLowerCase() === want);
      if (m) return m.user;
    }
    return null;
  }

  /* a direct message to her: answered only for a contact with notes (src/dm.mjs), from those notes */
  async onDirect(m) {
    if (this.cfg.directReplies === false) return;
    this.directs ??= new DirectReplies({
      dataDir: this.dataDir, log: this.log, claude: this.services.claude, model: this.cfg.answerModel, cacheTtl: this.cfg.answerCacheTtl,
      canSpend: () => !this.dailyOver(), addSpend: d => this.addSpend(d),
      dmOwner: text => this.sendOut({ to: "owner", text }),
    });
    await this.directs.onDirect({ userId: m.author.id, username: m.author.username, text: m.content, reply: text => m.channel.send({ content: text, allowedMentions: { parse: [] } }) });
  }

  /* The bot's owner (a team's owner, or the one owner), asked of Discord once and kept; null when it can't be told.
     A team's owner is its ownerId: its `owner` member can be missing (review 13). */
  async botOwner() {
    if (this.ownerCache) return this.ownerCache;
    const c = this.client ?? this.readyClient;
    try {
      const app = await c?.application?.fetch?.();
      const o = app?.owner;
      const team = !!o && typeof o.send !== "function" && ("owner" in o || "ownerId" in o || "members" in o);
      const id = team ? o.ownerId ?? o.owner?.user?.id : o?.id;
      if (typeof app?.botPublic === "boolean") this.appPublic = app.botPublic;
      if (id) this.ownerCache = { id: String(id), user: team ? o.owner?.user ?? null : o };
    } catch (e) { this.log.warn(`couldn't find the bot's owner: ${e.message}`); }
    return this.ownerCache ?? null;
  }

  async botOwnerId() { return (await this.botOwner())?.id ?? null; }

  async isBotOwner(userId) {
    const id = await this.botOwnerId();
    return !!id && !!userId && String(userId) === id;
  }

  /* Who may start or end a session, and ask with no session running (Rhea, 2026-12-14, security note ABS-5: "Me and
     the GM"): the bot's owner, or the table's GM as speakerOf tells it (speakers.json's GM; without a role there,
     whoever may manage the server). During a session anyone at the table still asks (d-3) and anyone can say stop.
     An owner lookup over 1 s counts as not the owner, so a slash command still answers in time. */
  async mayControl(guild, userId, table = null) {
    /* when speakers.json names a GM, only they are the GM here: a server admin not in it is not (review of 0.2.3) */
    const known = this.speakers(table);
    const named = Object.values(known).some(s => s?.role === "GM");
    if (named ? known[userId]?.role === "GM" : guild && this.speakerOf(guild, userId, table).role === "GM") return true;
    let timer;
    /* 1 s: with a thread's channel looked up first (up to 1.5 s) the reply still comes inside Discord's 3 s (review) */
    const slow = new Promise(r => { timer = setTimeout(() => r(false), 1000); });
    try { return await Promise.race([this.isBotOwner(userId), slow]); } finally { clearTimeout(timer); }
  }

  /* Whether money is shown to the table there: a table's "costs" setting ("channel" or "owner") wins; without one,
     only on a server the bot's owner owns, or the one legacy table when config.json's guildId names its server.
     Not knowing whose server it is counts as someone else's, so a cost is never posted by mistake; a lookup taking
     over 1.5 s counts as not knowing (a slash command has 3 s to answer; review 13). */
  async costsPublic(guild, table) {
    if (table?.costs === "channel") return true;
    if (table?.costs === "owner") return false;
    if (table?.legacy && table.server) return true;
    if (!guild?.ownerId) return false;
    let timer;
    const slow = new Promise(r => { timer = setTimeout(() => r(false), 1500); });
    try { return await Promise.race([this.isBotOwner(guild.ownerId), slow]); } finally { clearTimeout(timer); }
  }

  /* one approved message: a direct message to the bot's owner or a user, or a post in a text channel. No pings. */
  async sendOut({ to, text, contact = null }) {
    const c = this.client ?? this.readyClient;
    if (!c) throw new Error("not logged in to Discord");
    const content = { content: text, allowedMentions: { parse: [] } };
    let user;
    if (to === "owner") {
      const o = await this.botOwner();
      user = o?.user?.send ? o.user : o?.id ? await c.users.fetch(o.id).catch(() => null) : null;
      if (!user?.send) throw new Error("couldn't find the bot's owner");
    } else if (to.user) {
      user = await c.users.fetch(to.user);
    } else if (to.username) {
      /* a contact named by username goes to the person first pinned for it, never to whoever holds the username today
         (security note ABS-1); the first send searches and pins */
      const name = contact ?? to.username;
      const pins = readPins(this.dataDir);
      if (pins instanceof Error) throw new Error(`contact-ids.json can't be read (${pins.message}); not sent by username until it's fixed`);
      if (Object.hasOwn(pins, name) && pins[name]) {
        user = await c.users.fetch(String(pins[name])).catch(() => null);
        if (!user) throw new Error(`couldn't reach ${name} (${pins[name]}), the person first seen with that username`);
      } else {
        user = await this.findUser(to.username);
        if (!user) throw new Error(`no one with the username ${to.username} on a server I'm in`);
        const e = pinContact(this.dataDir, name, user.id);
        if (e) throw new Error(`couldn't keep ${name}'s id (${e.message}); not sent, so it can't go to someone else later`);
      }
    }
    if (user) {
      const m = await user.send(content);
      return { where: `direct message to ${user.username ?? user.id}`, id: m?.id };
    }
    const ch = await c.channels.fetch(to.channel).catch(() => null);
    if (!ch?.guild || !ch.isTextBased?.() || ch.isVoiceBased?.()) throw new Error(`channel ${to.channel} isn't a text channel on a server I'm in`);
    const m = await ch.send(content);
    return { where: `#${ch.name} in ${ch.guild.name}`, id: m?.id };
  }

  async register(g) {
    try { await g.commands.set([angelCommand()]); this.log.info(`/angel is ready in ${g.name}`); }
    catch (e) { this.log.warn(`couldn't register /angel in ${g.name}: ${e.message}`); }
  }

  async onNewServer(g) {
    this.log.info(`invited to the server ${g.name} (id ${g.id})`);
    /* a table naming this server by name gets its id now, if no other server she is in has that name */
    const all = [...(this.client?.guilds?.cache?.values?.() ?? [])];
    pinServers(this.tables(), all.some(x => x.id === g.id) ? all : [...all, g], this.log);
    if (this.serves(g)) await this.register(g);
    else this.log.info(`no table is on ${g.name}, so /angel isn't set up there (a table.json with "server": "${g.id}" does it)`);
  }

  /* ---- tables (0.2.0): read each time, so a table.json edit counts without a restart ---- */
  tables() {
    const t = loadTables({ dir: this.tablesDir, guildId: this.cfg.guildId, legacyFiles: { ...LOCAL_FILES, speakers: this.speakersFile } });
    for (const p of t.problems) if (!this.warnedTables.has(p)) { this.warnedTables.add(p); this.log.warn(p); }
    return t;
  }

  /* the table for where something was typed; null when none is set up there */
  tableFor(guild, channel) { return pickTable(this.tables(), guild, channel); }

  /* A session joined with a table picked by name keeps it for what is typed in its own channel and thread: there the
     channel's usual table would otherwise win and lock out leave, stop and typed questions (2026-12-05) */
  liveByName(live, channelId) {
    return !!live?.byName && !!channelId && [live.textChannel?.id, live.thread?.id].filter(Boolean).map(String).includes(String(channelId));
  }

  /* a table answers only on its own server. Before tables, guildId set meant only there (every answer costs money);
     compared as text, since an id is too long to survive being written as a JSON number */
  serves(guild) {
    const g = typeof guild === "object" && guild ? guild : { id: guild };
    return this.tables().list.some(t => onServer(t, g));
  }

  /* the live session belongs to this table (tables are read afresh each time, so compared by folder) */
  sameTable(live, table) { return !!live && !!table && live.table.name === table.name && live.table.dir === table.dir; }

  /* ---- spending: a cap per session (in Session) and one per day for everything ---- */
  /* optout.json written; false when it couldn't be (logged, and the owner told once until a write works again) */
  saveOptout() {
    if (this.optoutDamaged) return false; /* left for the owner to look at, never written over */
    const ok = writeJson(this.optoutFile, [...this.optout], e => {
      this.log.error(`couldn't save optout.json (${e.message}): the opt-outs hold until a restart and are tried again`);
      if (!this.warnedOptout) { this.warnedOptout = true; this.sendOut({ to: "owner", text: `⚠️ I couldn't save optout.json (${e.message}). Opt-outs hold until I restart; I'll keep trying.` }).catch(() => {}); }
    });
    this.optoutUnsaved = !ok;
    if (ok) this.warnedOptout = false;
    return ok;
  }

  ledgerToday() {
    if (this.ledger.day !== today()) this.ledger = { day: today(), dollars: 0 };
    this.ledger.dollars = Number(this.ledger.dollars) || 0;
    return this.ledger;
  }
  addSpend(dollars) {
    if (!(dollars > 0)) return;
    this.ledgerToday().dollars += dollars;
    this.saveLedger();
  }
  saveLedger() {
    if (this.keepLedgerFile) return; /* a damaged ledger that couldn't be copied aside is left for the owner */
    if (writeJson(this.spendFile, this.ledger, e => { if (!this.warnedLedger) { this.warnedLedger = true; this.log.warn(`couldn't write today's spending to ${path.basename(this.spendFile)} (${e.message}); it is kept in memory and tried again`); } })) this.warnedLedger = false;
  }
  spentToday() {
    let live = 0;
    for (const s of this.sessions.values()) live += s.session.spent();
    return this.ledgerToday().dollars + live;
  }
  /* a total that isn't a number (a price typed wrongly) counts as over: never as "nothing spent" */
  dailyOver() { const spent = this.spentToday(); return !Number.isFinite(spent) || spent >= this.cfg.maxDailyDollars; }

  /* who said it: speakers.json first (character name, role), then their Discord name. Without a role in the file,
     whoever may manage the server counts as the GM. */
  speakers(table = null) {
    const file = table?.files?.speakers ?? this.speakersFile;
    /* one warning per file, so a second table's broken file is named too */
    this.warnedSpeakerFiles ??= new Set();
    return readSpeakers(file, { onError: e => { if (!this.warnedSpeakerFiles.has(file)) { this.warnedSpeakerFiles.add(file); this.log.warn(`speakers.json can't be read (${e.message}); using Discord names until it's fixed`); } } });
  }

  speakerOf(guild, userId, table = null) {
    const known = this.speakers(table)[userId];
    const member = guild.members.cache.get(userId);
    const manages = member?.permissions?.has?.(PermissionFlagsBits.ManageGuild) ?? false;
    const role = known?.role ? (known.role === "GM" ? "GM" : "player") : (manages ? "GM" : "player");
    /* a nickname like "Bob (GM)" would read as a GM line in the transcript Angel is given */
    return { name: cleanName(known?.name || member?.displayName) || "Someone", role };
  }

  gmName(guild, table = null) {
    const gm = Object.values(this.speakers(table)).find(s => s?.role === "GM");
    if (gm?.name) return gm.name;
    const owner = guild ? guild.members.cache.get(guild.ownerId) : null;
    return owner?.displayName ?? "";
  }

  /* without the Server Members intent the owner isn't always cached: fetch that one member (allowed without it) */
  async knowOwner(guild) {
    if (guild?.ownerId && !guild.members.cache.has(guild.ownerId)) await guild.members.fetch(guild.ownerId).catch(() => {});
  }

  async onInteraction(i) {
    /* /angel join's table choice, offered as it is typed: only this server's tables */
    if (i.isAutocomplete?.() && i.commandName === "angel") {
      const g = i.guild ?? { id: i.guildId };
      const tables = this.tables();
      const choices = tables.list.some(t => onServer(t, g)) ? tableChoices(tables, g, i.options?.getFocused?.() ?? "") : [];
      return i.respond(choices).catch(e => this.log.warn(`couldn't offer the tables: ${e.message}`));
    }
    /* a table picked from the list a plain /angel join offered: joined as if typed with table: */
    if (i.isStringSelectMenu?.() && i.customId === PICK_TABLE_ID) {
      const g = i.guild ?? { id: i.guildId };
      if (!this.serves(i.guild ?? i.guildId)) return i.reply({ content: "No table is set up for this server, so I don't work here.", ...EPHEMERAL });
      const name = String(i.values?.[0] ?? "");
      const pick = pickTable(this.tables(), g, i.channel ?? { id: i.channelId }, { name });
      /* "Picked", not "Joining": the checks (who may, already in, the cap) come after (review 21) */
      try { await i.update({ content: pick.table ? `Picked **${shownName(pick.table)}**.` : noTableText(pick), components: [] }); }
      catch (e) { return this.log.warn(`couldn't take the table picked for /angel join: ${e.message}`); }
      if (!pick.table) return;
      return this.join(afterPick(i), pick);
    }
    if (!i.isChatInputCommand?.() || i.commandName !== "angel") return;
    if (!this.serves(i.guild ?? i.guildId)) return i.reply({ content: "No table is set up for this server, so I don't work here.", ...EPHEMERAL });
    const sub = i.options.getSubcommand();
    const live = this.sessions.get(i.guildId);
    /* the table of the channel it was typed in; the live session's table when it is the same one. A channel not
       cached (a thread) is fetched, so a thread is still known by its parent (review 1 of 0.2.0) */
    /* looked up only where it matters: a server with more than one table (review 3) */
    const shared = this.tables().list.filter(t => !t.byName && onServer(t, i.guild ?? { id: i.guildId })).length > 1;
    const typedIn = i.channel ?? (shared ? await lookUp(i.client, i.channelId) : null) ?? { id: i.channelId, unknown: true };
    const wanted = sub === "join" ? i.options.getString("table") : null;
    const pick = wanted ? pickTable(this.tables(), i.guild ?? { id: i.guildId }, typedIn, { name: wanted })
      : this.liveByName(live, i.channelId) ? { table: live.table } : this.tableFor(i.guild ?? { id: i.guildId }, typedIn);
    const table = this.sameTable(live, pick.table) ? live.table : pick.table;
    if (sub === "join") {
      /* a plain join on a server with a table picked by name asks which (the owner, 2026-12-14: "doing a join should
         then ask you to pick", after a game ran as the channel's usual table when the by-name one was meant): a list
         of this server's tables, the usual one first. Only there: elsewhere each channel's table is unambiguous */
      if (!wanted && !live && !this.joining.has(i.guildId)) {
        const g = i.guild ?? { id: i.guildId };
        const tables = this.tables();
        const choices = tableChoices(tables, g, "");
        if (choices.length > 1 && tables.list.some(t => t.byName && onServer(t, g))) return i.reply(tablePicker(choices, pick.table?.name));
      }
      return this.join(i, pick);
    }
    /* leave, stop and status are about the server's one session: from another table's channel they don't touch it
       (review 3 of 0.2.0) */
    /* only while the session's table still exists: a table renamed, or tables/ made during a session, never locks
       leave and stop (review 4); a channel with no table may still end it */
    if (["leave", "stop", "status", "rejoin"].includes(sub) && live && pick.table && !this.sameTable(live, pick.table) && this.tables().list.some(t => this.sameTable(live, t) && onServer(t, i.guild ?? { id: i.guildId }))) {
      return i.reply({ content: `I'm listening for another table on this server right now (${shownName(live.table)}). Use \`/angel ${sub}\` in its channel.`, ...EPHEMERAL });
    }
    if (sub === "leave") {
      if (!live) return i.reply({ content: "I'm not in a voice channel right now.", ...EPHEMERAL });
      if (!(await this.mayControl(i.guild, i.user?.id, live.table))) return i.reply({ content: CONTROL_ONLY.leave, ...EPHEMERAL });
      await i.reply("Okay, I'm off. Good game!");
      return this.end(i.guildId, "left by /angel leave");
    }
    if (sub === "ask") {
      if (!table) return i.reply({ content: noTableText(pick), ...EPHEMERAL });
      if (!table.answers) {
        if (this.sameTable(live, table)) {
          const who = this.speakerOf(i.guild, i.user.id, table);
          live.session.transcript.add({ at: Date.now(), userId: i.user.id, speaker: who.name, role: who.role, text: i.options.getString("question", true), kind: "text" });
        }
        return i.reply({ content: LISTEN_ONLY_REPLY, ...NO_PINGS });
      }
      await i.deferReply();
      const who = this.speakerOf(i.guild, i.user.id, table);
      const question = i.options.getString("question", true);
      const edit = text => i.editReply({ content: text, ...NO_PINGS });
      const reply = { send: async text => { await edit(text); return { edit }; } };
      if (this.sameTable(live, table)) return live.session.textQuestion({ userId: i.user.id, asker: who.name, role: who.role, text: question, reply });
      if (!(await this.mayControl(i.guild, i.user?.id, table))) return edit(CONTROL_ONLY.ask);
      return this.answerAlone({ question, asker: who.name, reply, guild: i.guild, table });
    }
    if (sub === "stop") {
      live?.session.stop();
      return i.reply({ content: live ? "Okay, hush." : "I'm not talking.", ...EPHEMERAL });
    }
    if (sub === "optout") {
      const out = !this.optout.has(i.user.id);
      if (out) { this.optout.add(i.user.id); live?.session.voice.ignore(i.user.id); }
      else this.optout.delete(i.user.id);
      /* a write that fails is said, not hidden behind "Done" (security note ABS-4): it holds for this run, is tried
         again at the next change and at every session's end, and the owner is told */
      const saved = this.saveOptout();
      const unsaved = saved ? "" : "\n-# (I couldn't save this to disk just now, so it holds until I restart. I'll keep trying, and I've told my owner.)";
      return i.reply({ content: (out ? "Done: I won't transcribe your voice. Typed questions still work. `/angel optout` again to undo." : "I'll transcribe your voice again.") + unsaved, ...EPHEMERAL });
    }
    if (sub === "iam") {
      /* brackets and parentheses are dropped, so nobody can make their line read "(GM)" */
      const name = cleanName(i.options.getString("name", true)).slice(0, 40);
      if (!name) return i.reply({ content: "That name came out empty. Try plain letters?", ...EPHEMERAL });
      /* the name is kept for this table only (0.2.0): a character name belongs to one game */
      if (!table) return i.reply({ content: noTableText(pick), ...EPHEMERAL });
      const file = table.files.speakers;
      let speakers;
      try { speakers = readSpeakers(file, { strict: true }); }
      catch (e) {
        /* never write over a file someone edited by hand and broke: it would lose everyone else's names */
        return i.reply({ content: `speakers.json has a mistake in it (${e.message}), so I didn't change it. Ask the GM to fix it.`, ...EPHEMERAL });
      }
      speakers[i.user.id] = { ...(speakers[i.user.id] ?? {}), name };
      writeSpeakers(speakers, file);
      return i.reply({ content: `Got it, I'll call you ${name}.`, ...EPHEMERAL });
    }
    /* a test of the rejoin path (hr-19): only whoever started this session, since it costs the table a few seconds
       of transcript; never counted against the rejoins her hearing may use */
    if (sub === "rejoin") {
      if (!live) return i.reply({ content: "I'm not in a voice channel right now.", ...EPHEMERAL });
      if (live.ownerId && i.user?.id !== live.ownerId && !(await this.mayControl(i.guild, i.user?.id, live.table))) return i.reply({ content: "Only whoever started this session, the GM or my owner can make me rejoin.", ...EPHEMERAL });
      const r = live.session.rejoinOnPurpose();
      const text = r === "rejoining" ? "Okay, I'm leaving and rejoining the voice channel now. I'll say in the session's thread when I'm back."
        : r === "busy" ? "I'm already rejoining the voice channel."
        : "I can't rejoin right now.";
      return i.reply({ content: text, ...EPHEMERAL });
    }
    if (sub === "status") {
      if (!live) return i.reply({ content: "I'm not listening anywhere right now. `/angel join` from a voice channel to start.", ...EPHEMERAL });
      const s = live.session.status();
      /* where the cost isn't posted, only the bot's owner sees it here too */
      const money = (await this.costsPublic(i.guild, live.table)) || (await this.isBotOwner(i.user?.id));
      if (!money) return i.reply({ content: `Listening in <#${live.voiceChannelId}> for ${s.minutes} min: ${s.lines} lines${s.listenOnly ? "" : `, ${s.questions} questions`}.`, ...EPHEMERAL });
      return i.reply({ content: `Listening in <#${live.voiceChannelId}> for ${s.minutes} min: ${s.lines} lines, ${s.questions} questions, about $${s.dollars.toFixed(2)} so far (cap $${this.cfg.maxSessionDollars} a session, $${this.cfg.maxDailyDollars} a day; $${this.spentToday().toFixed(2)} today)${s.capped ? ", cap reached" : ""}.`, ...EPHEMERAL });
    }
  }

  async join(i, pick = this.tableFor(i.guild ?? { id: i.guildId }, i.channel ?? { id: i.channelId })) {
    const table = pick.table;
    /* no table set up where it was typed, or the table named isn't one of this server's: she doesn't join (only this
       server's tables can be picked by name, so another server's rulings can't be loaded here) */
    if (!table) return i.reply({ content: noTableText(pick), ...EPHEMERAL });
    if (!(await this.mayControl(i.guild, i.user?.id, table))) return i.reply({ content: CONTROL_ONLY.join, ...EPHEMERAL });
    if (this.optoutDamaged) return i.reply({ content: "I can't start a session: my list of who opted out of transcription (optout.json) is damaged, and I won't transcribe anyone until it's fixed. My owner has been told.", ...EPHEMERAL });
    const channel = i.member?.voice?.channel;
    if (!channel) return i.reply({ content: "Join a voice channel first, then use `/angel join`.", ...EPHEMERAL });
    /* a voice channel another table names is that table's game: not joined as this one (review 1 of 0.2.0) */
    const naming = namedBy(this.tables(), channel.guild ?? i.guild, channel);
    /* a table picked by name is the caller's own choice, made for a game played in another table's channels (review 17);
       only a by-name table: a channel table picked from the list or typed still keeps to its own channels (review 21) */
    if (!(pick.byName && table.byName) && naming.length && !naming.some(t => t.name === table.name)) return i.reply({ content: `That voice channel belongs to another table (${naming.map(shownName).join(", ")}). Type \`/angel join\` in that table's text channel.`, ...EPHEMERAL });
    if (this.sessions.has(i.guildId)) return i.reply({ content: `I'm already listening in <#${this.sessions.get(i.guildId).voiceChannelId}>.`, ...EPHEMERAL });
    /* marked before the first await, so a second /angel join in the same moment can't make a second session */
    if (this.joining.has(i.guildId)) return i.reply({ content: "I'm already on my way in.", ...EPHEMERAL });
    if (this.dailyOver()) return i.reply({ content: `I've reached today's spending cap ($${this.cfg.maxDailyDollars}). I can join again tomorrow.`, ...EPHEMERAL });
    /* files just replaced, a restart a moment away (src/selfupdate.mjs) */
    if (this.updating) return i.reply({ content: "I'm just putting in an update. Try again in about half a minute.", ...EPHEMERAL });
    this.joining.add(i.guildId);
    try {
      await i.deferReply();
      const { log, cfg } = this;
      /* the text channel first: if it can't be had, no voice connection is left open */
      const textChannel = i.channel ?? await i.client.channels.fetch(i.channelId).catch(() => null);
      if (!textChannel?.send) return i.editReply("I can't post in this channel. Check that I may View Channel and Send Messages here.");
      const isBot = id => channel.guild.members.cache.get(id)?.user.bot ?? this.client?.users?.cache?.get(id)?.bot ?? false;
      const voice = new this.VoiceLinkClass({
        channel, log,
        silenceMs: cfg.silenceMs, maxUtteranceSeconds: cfg.maxUtteranceSeconds, echoGuardMs: cfg.echoGuardMs,
        /* other bots (Archivist, music bots) are never transcribed; a member not cached yet is checked by the user cache */
        shouldListen: id => !this.optout.has(id) && !isBot(id),
        /* who counts for "is the table busy": people, opted out or not (only that they talk is used) */
        isPerson: id => !isBot(id),
      });
      try { await voice.join(); }
      catch (e) { voice.leave(); return i.editReply(e.message); }
      /* anything failing after the voice join leaves voice and drops the half-made session, instead of sitting in
         the call with no session (thread review, 2026-11-14) */
      let made = null, begun = null, feed = null, hear = null;
      try {
        await this.knowOwner(channel.guild);
        const startedAt = Date.now();
        /* one thread holds everything she posts, so the channel stays clean (Rhea, 2026-11-14), and a second join on
           the same day goes on in that day's thread (Rhea the same evening, after six threads of one name: "One
           thread per day"); without the thread permissions she falls back to the channel itself */
        let thread = null, madeNow = false;
        /* only a thread made by this join is deleted if the join fails: a reused one holds today's earlier answers */
        made = () => (madeNow ? thread : null);
        const me = textChannel.guild?.members?.me;
        const mayThread = !me || !textChannel.permissionsFor || textChannel.permissionsFor(me)?.has?.(["CreatePublicThreads", "SendMessagesInThreads"]) !== false;
        if (cfg.sessionThread && !textChannel.threads?.create) log.info("no thread: this channel can't hold threads (a voice channel's chat or a thread); posting here");
        else if (cfg.sessionThread && !mayThread) log.warn("no thread: Angel lacks Create Public Threads or Send Messages in Threads here; posting in the channel");
        if (cfg.sessionThread && textChannel.threads?.create && mayThread) {
          const within5s = work => Promise.race([work, new Promise((_, no) => setTimeout(() => no(new Error("Discord took over 5 seconds")), 5000).unref?.())]);
          const name = threadName(startedAt);
          /* today's thread, if she made one in this channel; the newest when there are several. A session's thread is
             closed (archived) when it ends, and Discord's list of active threads leaves closed ones out, so the closed
             ones are looked through too and today's is opened again (review 7: looking only at the active list made a
             new thread at every second join) */
          const ours = list => [...(list?.values?.() ?? [])].filter(t => t.name === name && !t.locked && (!this.client?.user?.id || t.ownerId === this.client.user.id))
            .sort((a, b) => (b.createdTimestamp ?? 0) - (a.createdTimestamp ?? 0));
          try {
            const open = textChannel.threads.fetchActive ? (await within5s(textChannel.threads.fetchActive())).threads : null;
            thread = ours(open).find(t => !t.archived) ?? null;
            if (!thread && textChannel.threads.fetchArchived) {
              const closed = ours((await within5s(textChannel.threads.fetchArchived({ type: "public", limit: 25 }))).threads)[0];
              if (closed?.setArchived) { await within5s(closed.setArchived(false, "Angel's session, again today")); thread = closed; }
            }
          } catch (e) { log.info(`couldn't find or reopen today's thread (${e.message}); starting a new one`); thread = null; }
          if (!thread) {
            try { thread = await within5s(textChannel.threads.create({ name, autoArchiveDuration: 1440, reason: "Angel's session" })); madeNow = true; }
            catch (e) { log.warn(`couldn't start a thread, posting in the channel instead: ${e.message}`); }
          } else log.info("going on in today's thread");
        }
        let home = thread ?? textChannel;
        const post = { send: text => home.send({ content: text, ...NO_PINGS }) };
        /* when she stops hearing, whoever started the session is told at once, in writing and never aloud (Rhea,
           2026-11-22, after 85 minutes unheard: "she really needs to message me and tell me"): a direct message, and
           the same words where the session posts, with a ping there only if the direct message couldn't be sent */
        const owner = i.user;
        const where = `**${channel.name}** (${channel.guild.name})`;
        const alert = async text => {
          const content = String(text).replaceAll("{where}", where);
          let direct = false;
          if (owner?.send) {
            try { await owner.send({ content }); direct = true; }
            catch (e) { log.warn(`couldn't send ${owner.username ?? "the owner"} a direct message: ${e.message}`); }
          }
          const here = direct || !owner?.id ? { content, ...NO_PINGS } : { content: `<@${owner.id}> ${content}`, allowedMentions: { parse: [], users: [owner.id], repliedUser: false } };
          await home.send(here).catch(e => log.warn(`couldn't post the warning in the channel: ${e.message}`));
        };
        /* everything the session reads is this table's own: key terms, house rules, speakers, transcript folder */
        const own = table.legacy || !this.services.keytermsOf ? null : this.services.keytermsOf(table);
        /* where she answers, "stop" is a key term too, so "Angel, stop" isn't heard as "Angel's top" (0.2.1); not
           where she only listens, where it would only pull "top" towards "stop" in table talk */
        const terms = own && table.answers && !own.some(t => t.toLowerCase() === "stop") ? [...own.slice(0, 1), "stop", ...own.slice(1)].slice(0, 100) : own;
        const sessionsDir = table.legacy ? path.join(this.dataDir, "sessions") : path.join(this.dataDir, "sessions", table.name);
        const showCosts = await this.costsPublic(channel.guild, table);
        /* names said here sent live to the table's site (0.2.1), when its table.json has a site block and the key is there */
        feed = table.site ? feedFor(table, { fetchImpl: this.fetchImpl, log, readFile: this.readFile }) : null;
        if (feed && this.feedEnds.has(feed.game)) feed.waitFor(this.feedEnds.get(feed.game));
        /* what is said here, sent at once to the owner's Foundry bridge for the Claude chat that follows the game (0.2.4) */
        hear = this.liveFeedFor(table, { session: folderName(startedAt), log });
        /* her quick answers, with the chat behind them (0.2.5): only where that chat hears the table, and never at a table told she won't answer */
        const quick = hear?.quick && table.answers && this.services.quick ? new Quick({ ask: this.services.quick, maxDollars: cfg.quickMaxDollars, log, settle: line => hear.settle(line) }) : null;
        if (quick) voice.lullMs = cfg.quickLullMs;
        const session = new Session({
          cfg, voice, post, log, showCosts,
          stt: terms ? (wav, o = {}) => this.services.stt(wav, { ...o, terms }) : this.services.stt,
          tts: this.services.tts, gate: this.services.gate,
          hold: this.services.hold, readyLine: this.services.readyLine,
          answer: q => this.services.answer({ ...q, gmName: this.gmName(channel.guild, table), table }),
          speakerOf: id => this.speakerOf(channel.guild, id, table),
          keytermCount: terms ? terms.length : this.services.keytermCount,
          dailyOver: () => this.dailyOver(),
          listenOnly: !table.answers,
          shared: table.shared ?? {},
          quietTest: table.quietTest === true,
          alert, quick,
          transcript: new Transcript({ dir: cfg.saveTranscript ? path.join(sessionsDir, folderName(startedAt)) : null, startedAt, title: channel.guild.name, onLine: feed || hear ? line => { try { feed?.push(line); } finally { hear?.push(line); } } : null }),
        });
        begun = session;
        voice.on("lost", why => {
          /* only for the session this voice link belongs to, and once (review 2 of the hearing watch) */
          if (this.sessions.get(i.guildId)?.session !== session || session.ended) return;
          const note = (why === "deaf"
            ? "⚠️ I kept losing the sound in {where} even after rejoining, so I've left the voice channel and stopped transcribing. `/angel join` brings me back."
            : "⚠️ I lost the voice connection in {where} and couldn't get it back, so I've stopped transcribing. `/angel join` brings me back.").replaceAll("{where}", where);
          /* the note goes in the channel at once, ahead of the summary that closes the thread, and the session ends
             without waiting for anything; the owner is told directly as well (at a table where she only listens
             nobody is watching her thread), and pinged in the channel only if that can't be sent */
          home.send({ content: note, ...NO_PINGS }).catch(() => {});
          const place = home;
          if (owner?.send) {
            Promise.resolve().then(() => owner.send({ content: note })).catch(e => {
              log.warn(`couldn't send ${owner.username ?? "the owner"} a direct message: ${e.message}`);
              return place.send({ content: `<@${owner.id}> ${note}`, allowedMentions: { parse: [], users: [owner.id], repliedUser: false } });
            }).catch(e => log.warn(`couldn't ping the owner about the lost connection: ${e.message}`));
          }
          this.end(i.guildId, why === "deaf" ? "kept going deaf" : "voice connection lost").catch(e => this.log.error(`ending the session failed: ${e.message}`));
        });
        voice.on("rejoined", e => { session.rejoined(e).catch(err => log.warn(`after rejoining: ${err.message}`)); });
        this.sessions.set(i.guildId, { session, table, byName: !!pick.byName, feed, hear, guild: i.guild ?? null, ownerId: owner?.id ?? null, voiceChannelId: channel.id, textChannel, home, thread, emptyTimer: null });
        await session.start();
        if (feed) { feed.start(); log.info(`table ${table.name}: names said here are sent live to its site`); }
        if (hear) log.info(`table ${table.name}: what is said here is sent live to the owner's bridge`);
        const keptOn = table.keptBy ? `on ${table.keptBy}'s computer` : "on the GM's computer";
        /* where she only listens she says so once, in writing, and never speaks (d-10) */
        const notice = table.answers
          ? `🎙️ I'm in **${channel.name}**, listening and transcribing so I can answer rules questions. Say "Angel, ..." or type \`@Angel ...\`. ` +
            `Only text is kept, never audio, ${keptOn}. \`/angel optout\` if you'd rather I didn't transcribe you; \`/angel stop\` or "Angel, stop" cuts me off; \`/angel leave\` when you're done.`
          : `🎙️ I'm in **${channel.name}**, listening and transcribing for the session's notes. At this table I only listen: I won't speak or answer questions. ` +
            `Only text is kept, never audio, ${keptOn}. \`/angel optout\` if you'd rather I didn't transcribe you; \`/angel leave\` when you're done.`;
        let inThread = false;
        if (thread) {
          try { await thread.send({ content: notice, ...NO_PINGS }); inThread = true; }
          catch (e) {
            /* made but can't be posted in: the channel after all */
            log.warn(`couldn't post in the thread, using the channel: ${e.message}`);
            home = textChannel;
            const live = this.sessions.get(i.guildId);
            if (live) { live.home = textChannel; live.thread = null; }
          }
        }
        /* no direct message at the join (Rhea, 2026-11-25: "I don't think Angel bot needs to DM me when she joins a
           channel anymore, that was more a test of the DMing"): the owner hears from her directly only when she stops
           hearing, and a warning that can't be sent that way pings them in the session's channel instead */
        if (inThread) await i.editReply(`🎙️ I'm in **${channel.name}**. Everything for this session is in <#${thread.id}>.`).catch(e => log.warn(`couldn't answer /angel join: ${e.message}`));
        else await i.editReply(notice).catch(e => log.warn(`couldn't answer /angel join: ${e.message}`));
      } catch (e) {
        /* its timer and decoders go with it (it leaves the voice channel itself) */
        try { begun?.end(); } catch { /* half made */ }
        /* never started: nothing to send or clear */
        feed?.drop(); hear?.drop();
        voice.leave();
        this.sessions.delete(i.guildId);
        const t = made?.();
        if (t?.delete) await t.delete().catch(() => {});
        log.error(`couldn't start the session: ${e.message}`);
        /* the detail is in the log; the channel gets a fixed sentence (security note ABS-6: nothing blanks this path) */
        return i.editReply("I couldn't start the session. The reason is in my log; try `/angel join` again in a moment.").catch(() => {});
      }
      log.info(`session started in ${channel.guild.name} / ${channel.name}${table.legacy ? "" : ` (table ${table.name}${pick.byName ? ", picked by name" : ""}, ${table.answers ? "answering" : "listening only"})`}`);
    } finally {
      this.joining.delete(i.guildId);
    }
  }

  async end(guildId, why) {
    const live = this.sessions.get(guildId);
    if (!live) return;
    this.sessions.delete(guildId);
    clearTimeout(live.emptyTimer);
    if (this.optoutUnsaved) this.saveOptout(); /* an opt-out that couldn't be saved is tried again (ABS-4) */
    const s = live.session.end();
    /* the site clears this table's live names; not waited for, so the summary never waits on the site */
    if (live.feed) {
      const game = live.feed.game;
      const ending = live.feed.end().catch(e => this.log.warn(`live names: ${e.message}`))
        .finally(() => { if (this.feedEnds.get(game) === ending) this.feedEnds.delete(game); });
      this.feedEnds.set(game, ending);
    }
    /* the live hearing's last lines; not waited for either, except at a shutdown */
    if (live.hear) { const ending = live.hear.end().catch(() => {}).finally(() => this.feedEnds.delete(live.hear)); this.feedEnds.set(live.hear, ending); }
    this.addSpend(s.dollars);
    this.bookLive();
    /* a check, an answer or a transcription still running when it ended can add a few cents afterwards: book those
       too (code review CR-8: every paid call, not only the answer), and never let a failure there go unhandled */
    let booked = s.dollars; const late = () => { const d = live.session.spentNow() - booked; if (d > 0) { booked += d; this.addSpend(d); } };
    const ending = live.session.settled().then(late).catch(e => this.log.warn(`couldn't book the session's late costs: ${e.message}`)).finally(() => this.lateCosts.delete(ending));
    this.lateCosts.set(ending, late);
    this.log.info(`session ended (${why}): ${JSON.stringify(s)}`);
    /* the cost is posted only on the owner's own server (or where table.json says "costs": "channel"); anywhere else
       the table sees the summary without it and the owner gets the cost by direct message (Rhea, 2026-11-28: "When
       Angel is running on another server, and not mine, please don't post the cost at the end, instead please send
       that to me in a DM"). A direct message that can't be sent leaves the cost in the log line above, never the channel. */
    const guild = live.guild ?? live.textChannel?.guild ?? null;
    /* decided at the join, so the summary never waits on Discord (review 13) */
    const inPublic = live.session.showCosts !== false;
    try { await (live.home ?? live.textChannel).send(summaryText(s, { cost: inPublic })); } catch { /* channel gone */ }
    /* the session's thread is closed once its summary is in, so it's plain the session is over */
    if (live.thread?.setArchived) await live.thread.setArchived(true).catch(() => {});
    /* the direct message isn't waited for, so a slow one never holds up the next session's summary at shutdown
       (review 13); `costNote` is there for the tests */
    if (!inPublic) {
      const where = [guild?.name, live.table?.name ? `table ${shownName(live.table)}` : ""].filter(Boolean).join(", ");
      this.costNote = this.sendOut({ to: "owner", text: `${where ? `${where}: ` : ""}${summaryText(s)}` })
        .then(() => this.log.info("the session's cost was sent to the owner by direct message"))
        .catch(e => this.log.warn(`couldn't send the owner the session's cost: ${e.message}`));
    }
  }

  async endAll(why) {
    for (const id of [...this.sessions.keys()]) await this.end(id, why);
  }

  async onMessage(m) {
    if (m.author.bot) return;
    if (!m.guild) return this.onDirect(m);
    if (!this.serves(m.guild)) return;
    const live = this.sessions.get(m.guild.id);
    /* the table of the channel it was typed in (0.2.0); the session only hears its own table's channels */
    const picked = this.liveByName(live, m.channelId) ? live.table : this.tableFor(m.guild, m.channel ?? { id: m.channelId }).table;
    const mine = this.sameTable(live, picked) ? live : null;
    /* the session's table as it was at the join: a table.json edit mid-session never splits its voice and typed sides */
    const table = mine ? mine.table : picked;
    if (!table) return;
    /* a typed "Angel, stop" or "@Angel stop" stops her; it isn't a question */
    const asText = String(m.content ?? "").replace(new RegExp(`<@!?${this.client.user.id}>`, "g"), "Angel");
    if (isStopRequest(asText)) { mine?.session.stop(); return; }
    const q = typedQuestion(m.content, this.client.user.id);
    const who = this.speakerOf(m.guild, m.author.id, table);
    const inSession = mine && (m.channelId === mine.textChannel.id || m.channelId === mine.thread?.id);
    if (!q.asked) {
      /* table chat in the session's channel is part of the conversation Angel remembers */
      if (inSession && m.content.trim()) mine.session.transcript.add({ at: Date.now(), userId: m.author.id, speaker: who.name, role: who.role, text: m.content, kind: "text" });
      return;
    }
    /* where she only listens: one short line back, no lookup; in the session's channel it is kept in the transcript */
    if (!table.answers) {
      if (inSession) mine.session.transcript.add({ at: Date.now(), userId: m.author.id, speaker: who.name, role: who.role, text: asText, kind: "text" });
      await m.reply({ content: LISTEN_ONLY_REPLY, ...NO_PINGS }).catch(() => {});
      return;
    }
    /* asked in the channel while the session has a thread: answered in the thread, to keep the channel clean */
    const toThread = mine?.thread && m.channelId === mine.textChannel.id;
    const reply = toThread ? { send: text => mine.thread.send({ content: text, ...NO_PINGS }) } : { send: text => m.reply({ content: text, ...NO_PINGS }) };
    /* a 🧵 on the question in the channel says where the answer went, without adding text there */
    if (toThread) m.react?.("🧵")?.catch?.(() => {});
    if (mine) return mine.session.textQuestion({ userId: m.author.id, asker: who.name, role: who.role, text: q.question, reply });
    if (!(await this.mayControl(m.guild, m.author.id, table))) { await reply.send(CONTROL_ONLY.ask).catch(() => {}); return; }
    return this.answerAlone({ question: q.question, asker: who.name, reply, guild: m.guild, table });
  }

  /* A typed question with no session running: answered in text only, with no conversation to draw on. */
  /* one at a time: each is checked against the day's cap after the one before it has been counted */
  answerAlone(q) {
    this.alone = (this.alone ?? Promise.resolve()).then(() => this.answerOne(q)).catch(e => this.log.error(`answering failed: ${e.message}`));
    return this.alone;
  }

  async answerOne({ question, asker, reply, guild, table = null }) {
    if (this.dailyOver()) {
      const amount = (await this.costsPublic(guild, table)) ? ` ($${this.cfg.maxDailyDollars})` : "";
      await reply.send(`I've reached today's spending cap${amount}, so I can't look that up until tomorrow.`).catch(() => {});
      return;
    }
    await this.knowOwner(guild);
    let msg = null;
    try { msg = await reply.send(`**${asker} asked:** ${shortQuestion(question)}\n-# Looking it up…`); } catch { /* keep going */ }
    let result;
    try { result = await this.services.answer({ conversation: "", question, asker, via: "text", gmName: this.gmName(guild, table), table }); }
    catch (e) {
      this.addSpend(e.dollars);
      this.log.error(`couldn't answer: ${e.message}`);
      result = { say: "Sorry, I couldn't reach my rules brain just then. Try me again in a moment?", sources: [] };
    }
    this.addSpend(result.dollars);
    const typed = typedAnswer({ asker, question, say: result.details ?? result.say, sources: result.sources, unchecked: result.failedLookups > 0 });
    try { if (msg?.edit) await msg.edit(typed); else await reply.send(typed); }
    catch (e) { this.log.warn(`couldn't post the answer: ${e.message}`); }
  }

  onVoiceState(oldState, newState) {
    const live = this.sessions.get(newState.guild.id);
    if (!live) return;
    /* Angel herself was disconnected or moved */
    if (newState.id === this.client.user.id && newState.channelId !== live.voiceChannelId) {
      /* not while she is leaving and joining again herself: Discord reports her own leave, and ending the session on
         it stopped the rejoin half-way, so she never came back (review 2 of the hearing watch; the rejoin of 0.1.3
         had never run live) */
      if (live.session?.voice?.rejoining) return;
      this.end(newState.guild.id, "removed from the voice channel").catch(e => this.log.error(`ending the session failed: ${e.message}`));
      return;
    }
    const channel = newState.guild.channels.cache.get(live.voiceChannelId);
    const people = channel?.members?.filter(mb => !mb.user.bot).size ?? 0;
    if (people === 0 && !live.emptyTimer) {
      live.emptyTimer = setTimeout(() => this.end(newState.guild.id, "the voice channel emptied").catch(e => this.log.error(`ending the session failed: ${e.message}`)), this.cfg.leaveWhenEmptySeconds * 1000);
    } else if (people > 0 && live.emptyTimer) {
      clearTimeout(live.emptyTimer); live.emptyTimer = null;
    }
  }

  async stop() {
    /* counted from the start: Windows gives about 4 s in all (review 16) */
    const deadline = Date.now() + 2500;
    clearInterval(this.bookTimer);
    this.outbox?.stop();
    this.modelWatch?.stop();
    await this.endAll("Angel is shutting down");
    /* the site told the sessions ended, within the 4 s Windows gives (it clears them itself after 30 minutes anyway) */
    const last = [...this.feedEnds.values(), ...this.lateCosts.keys()];
    if (last.length) await Promise.race([Promise.allSettled(last), new Promise(r => setTimeout(r, Math.max(0, deadline - Date.now())).unref?.())]);
    for (const book of this.lateCosts.values()) { try { book(); } catch { /* the rest is lost with the program */ } }
    this.client?.destroy();
  }
}

/* a channel the interaction didn't carry, looked up within 1.5 s so the reply still meets Discord's 3 s (review 2) */
async function lookUp(client, id) {
  if (!client?.channels?.fetch || !id) return null;
  let timer;
  const limit = new Promise(r => { timer = setTimeout(() => r(null), 1500); timer.unref?.(); });
  try { return await Promise.race([client.channels.fetch(id).catch(() => null), limit]); } finally { clearTimeout(timer); }
}

/* why /angel did nothing where it was typed */
export function noTableText(pick) {
  if (pick?.why === "unknown") return "I couldn't look this channel up, and more than one table is set up on this server, so I can't tell which table you mean. Try again in a moment, or use the table's own channel.";
  if (pick?.why === "noSuch") return `There's no table called "${pick.asked}" on this server${pick.names?.length ? ` (its tables: ${pick.names.join(", ")})` : ""}, so I didn't join.`;
  if (pick?.why === "byNameOnly") return `This server's tables are only used when picked by name (${pick.names.join(", ")}). Use \`/angel join\` with its table choice.`;
  if (pick?.why === "several") return `More than one table is set up on this server (${pick.names.join(", ")}), and none names this channel. Use the channel of your table.`;
  return "No table is set up for this channel, so I don't join or answer here.";
}

/* the Discord client's options: a direct-message channel isn't cached before its first message, so without the
   Channel partial none arrives; and pings off by default (security note ABS-8) */
export function clientOptions(intents) {
  return { intents, partials: [Partials.Channel], allowedMentions: { parse: [], repliedUser: false } };
}

/* brackets and parentheses dropped, spaces tidied */
export function cleanName(name) {
  return String(name ?? "").replace(/[()[\]{}<>]/g, "").replace(/\s+/g, " ").trim();
}

/* A JSON file as Notepad may save it (a byte-order mark, or UTF-16: `readText`). No file is the fallback; a file that
   exists but can't be read or parsed is the fallback too, but `onDamaged` is told (code review CR-7: a damaged
   spend.json read silently as "nothing spent today") */
function readJson(file, fallback, onDamaged = null) {
  let text;
  try { text = readText(file); }
  catch (e) { if (e.code !== "ENOENT") onDamaged?.(e); return fallback; }
  try { return JSON.parse(text); } catch (e) { onDamaged?.(e); return fallback; }
}
/* Written whole to a file beside it, then swapped in, so a crash mid-write can't leave half a file (which would
   read as an empty one and reset the day's spending). A write that fails (a virus scanner or a sync tool holding the
   file, a full disk) is reported and tried again at the next write: it must never stop Angel. */
function writeJson(file, value, onError = () => {}) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`, text = JSON.stringify(value, null, 2) + "\n";
    try { fs.writeFileSync(tmp, text); fs.renameSync(tmp, file); }
    catch { fs.writeFileSync(file, text); try { fs.rmSync(tmp, { force: true }); } catch { /* left for the next write */ } } /* the swap was refused (Windows, a file held open): write it straight */
    return true;
  } catch (e) { onError(e); return false; }
}
