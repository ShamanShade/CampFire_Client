/* Ember in the browser. Talks to the server over a WebSocket with the same JSON messages as
   the desktop app (see server.py). No libraries, no build step. */
"use strict";

const $ = (id) => document.getElementById(id);
const ADMIN_BADGE = "★";
const GROUP_MAX = 50, MAX_AVATAR = 1024 * 1024, MAX_BIO = 190, MAX_FILE = 5 * 1024 ** 3;
const URL_RE = /(https?:\/\/[^\s<]+)/g;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp)$/i, VIDEO_EXT = /\.(mp4|webm|mov|m4v)$/i, AUDIO_EXT = /\.(mp3|wav|ogg|m4a|flac)$/i;
const THEMES = ["Dark", "Midnight", "Ember", "Light"];
const LIGHT = { Light: true };

// Which server: config.js says (the GitHub website points at your DuckDNS name; the page the
// server hands out itself uses its own address), "?server=..." overrides, or the login box.
const CONFIG = window.CAMPFIRE || { server: null };
const DEFAULT_PORT = 55555;
function cleanServer(text) {
  let t = String(text || "").trim().replace(/^(https?|wss?):\/\//i, "").replace(/\/.*$/, "");
  if (!t) return "";
  if (!t.includes(".") && !t.includes(":")) t += ".duckdns.org";      // just the DuckDNS name
  if (!/:\d+$/.test(t)) t += ":" + DEFAULT_PORT;
  return t.toLowerCase();
}
const SERVER = {
  host: "",                         // "" = the server this page came from
  init() {
    const q = new URLSearchParams(location.search).get("server");
    if (q) { store.set("server", cleanServer(q)); history.replaceState(null, "", location.pathname); }
    if (CONFIG.server === "") this.host = "";
    else this.host = store.get("server", "") || cleanServer(CONFIG.server || "");
  },
  pick: CONFIG.server !== "",       // on GitHub: people can choose a server
  api(path) { return this.host ? `https://${this.host}${path}` : path; },
  ws() { return this.host ? `wss://${this.host}/ws` : `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws`; },
};

const S = {                         // everything we know
  ws: null, me: "", admin: false, decos: {}, token: "", features: [], rooms: [], users: {}, colors: {}, avatars: {},
  friends: [], requests: [], groups: [], voice: [], calls: {}, convs: {}, loaded: new Set(), current: "",
  unread: {}, dms: [], profiles: {}, giphy: "", creds: null, retry: 0, kicked: false, connected: false,
  roles: [], userRoles: {}, perms: [], privateRooms: {}, pending: [], signup: "", invites: [],
  replyTo: null, editing: null, typing: {}, typedAt: 0, reactTarget: null,
  blocked: [], reportCount: 0, reports: [], rules: "", contact: "",
};
const NATIVE = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
const QUICK_REACTIONS = ["👍", "❤️", "😂", "🔥", "😮", "😢", "🎉"];
const PERM_LABELS = { channels: "Create and delete channels", messages: "Delete other people's messages", kick: "Kick people",
  mute: "Mute people", ban: "Ban people", approve: "Approve new accounts and make invite codes", private: "See every private channel" };
const MENTION_RE = /(?<![\w@])@([A-Za-z0-9_-]{3,20})\b/g;
function can(perm) { return S.admin || S.perms.includes(perm); }
function sortedRoles() { return [...S.roles].sort((a, b) => (a.pos - b.pos) || (a.id - b.id)); }
function topRole(name) { const mine = S.userRoles[name] || []; return sortedRoles().find((r) => mine.includes(r.id)) || null; }

// ------------------------------------------------------------------ small helpers
function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "style" && typeof v === "object") Object.assign(e.style, v);
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false)
    e.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return e;
}
const store = {
  get(k, d) { try { const v = localStorage.getItem("campfire." + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("campfire." + k, JSON.stringify(v)); } catch { } },
  del(k) { try { localStorage.removeItem("campfire." + k); } catch { } },
};
function send(obj) {
  if (!S.ws || S.ws.readyState !== 1) { toast("Not connected - try again in a moment", true); return false; }
  S.ws.send(JSON.stringify(obj));
  return true;
}
function toast(text, err) {
  const t = el("div", { class: "toast" + (err ? " err" : ""), text });
  $("toasts").append(t);
  setTimeout(() => t.remove(), err ? 6000 : 4000);
}
function human(n) {
  for (const u of ["bytes", "KB", "MB", "GB"]) { if (n < 1024 || u === "GB") return (u === "bytes" ? n : n.toFixed(1)) + " " + u; n /= 1024; }
}
function clock(ts) { return new Date(ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); }
function when(ts) {
  const d = new Date(ts * 1000), now = new Date();
  const day = d.toDateString() === now.toDateString() ? "Today" :
    d.toDateString() === new Date(now - 864e5).toDateString() ? "Yesterday" : d.toLocaleDateString();
  return `${day} at ${clock(ts)}`;
}
function ci(a, b) { return a.toLowerCase() === b.toLowerCase(); }

// same colours as the desktop app: md5(name) picks from the palette
function md5hex(str) {
  const k = [], r = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  for (let i = 0; i < 64; i++) k[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) | 0;
  const bytes = new TextEncoder().encode(str), n = bytes.length, words = new Array(((n + 8) >> 6) * 16 + 16).fill(0);
  for (let i = 0; i < n; i++) words[i >> 2] |= bytes[i] << ((i % 4) * 8);
  words[n >> 2] |= 0x80 << ((n % 4) * 8);
  const total = (((n + 8) >> 6) + 1) * 16;
  words[total - 2] = n * 8;
  let [a0, b0, c0, d0] = [0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476];
  for (let o = 0; o < total; o += 16) {
    let [a, b, c, d] = [a0, b0, c0, d0];
    for (let i = 0; i < 64; i++) {
      let f, g;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
      else { f = c ^ (b | ~d); g = (7 * i) % 16; }
      const tmp = d; d = c; c = b;
      const x = (a + f + k[i] + words[o + g]) | 0, s = r[(i >> 4) * 4 + (i % 4)];
      b = (b + ((x << s) | (x >>> (32 - s)))) | 0; a = tmp;
    }
    a0 = (a0 + a) | 0; b0 = (b0 + b) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
  }
  return [a0, b0, c0, d0].map((v) => [0, 8, 16, 24].map((s) => ((v >>> s) & 255).toString(16).padStart(2, "0")).join("")).join("");
}
const PALETTE = ["#ff8a65", "#ffd54f", "#81c784", "#4fc3f7", "#ba68c8", "#f06292", "#4db6ac", "#aed581"];
const _colorCache = {};
function nameColor(name) {
  const key = name.toLowerCase();
  if (!(key in _colorCache)) _colorCache[key] = PALETTE[Number(BigInt("0x" + md5hex(key)) % BigInt(PALETTE.length))];
  return _colorCache[key];
}
function userColor(name) {
  const role = topRole(name);
  let c = S.colors[name] || (role && role.color) || nameColor(name);
  if (LIGHT[look().theme] && !S.colors[name] && !(role && role.color)) c = shade(c, 0.6);
  return c;
}
function shade(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v) => Math.max(0, Math.min(255, Math.round(v * f))).toString(16).padStart(2, "0");
  return "#" + ch(n >> 16) + ch((n >> 8) & 255) + ch(n & 255);
}
function avatarUrl(name) { const av = S.avatars[name]; return av ? SERVER.api(`/av/${av}`) : "avatar.png"; }
function avatar(name, big, attrs = {}) {
  const img = el("img", { class: "av" + (big ? " big" : ""), src: avatarUrl(name), alt: "", loading: "lazy", draggable: "false" });
  const deco = S.decos[name];
  if (!deco) { for (const [k, v] of Object.entries(attrs)) if (k.startsWith("on")) img.addEventListener(k.slice(2), v); return img; }
  return el("span", { class: "avw" + (big ? " big" : ""), ...attrs }, img, el("img", { class: "deco", src: `deco/${deco}.svg`, alt: "", draggable: "false" }));
}
function fileUrl(f, download) {
  return SERVER.api(`/file/${f.id}/${encodeURIComponent(f.name)}?t=${encodeURIComponent(S.token)}${download ? "&dl=1" : ""}`);
}

// ------------------------------------------------------------------ look (theme, size)
function look() {
  const l = Object.assign({ theme: "Ember", accent: "", size: "Normal", animations: true, notify: true }, store.get("look", {}));
  if (l.theme === "Campfire") l.theme = "Ember";           // the warm Campfire theme became Ember
  return l;
}
function applyLook() {
  const l = look();
  document.documentElement.dataset.theme = l.theme;
  document.documentElement.style.setProperty("--accent", l.accent || (l.theme === "Ember" ? "#9b3fd1" : "#5865f2"));
  document.body.classList.remove("size-Small", "size-Large", "size-Extra");
  if (l.size !== "Normal") document.body.classList.add("size-" + l.size);
  document.querySelector('meta[name="theme-color"]').content = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
}

// ------------------------------------------------------------------ connection
function connect() {
  let ws;
  try { ws = new WebSocket(SERVER.ws()); }
  catch (e) { loginError("That server address doesn't work: " + e.message); return; }
  S.ws = ws;
  ws.onmessage = (ev) => { let m; try { m = JSON.parse(ev.data); } catch { return; } handle(m); };
  ws.onclose = () => {
    if (S.ws !== ws) return;
    const was = S.connected;
    S.connected = false;
    if (S.kicked || !S.creds) return;
    if (!was && !S.everConnected) {           // never got in: say why instead of retrying forever
      loginError(SERVER.host ? `Couldn't reach ${SERVER.host}. Is the server running, with https set up?` : "Couldn't reach the server.");
      S.creds = null;
      return;
    }
    if (was) setStatus("Reconnecting...");
    const wait = Math.min(15000, 1000 * 2 ** S.retry++);
    setTimeout(() => { if (S.creds && !S.kicked) connect(); }, wait);
  };
}
function loginError(text) {
  $("loginerr").textContent = text;
  $("loginbtn").disabled = false; $("loginbtn").textContent = "Log in";
  showLogin();
}
function setStatus(text) { $("status").textContent = text; $("status").classList.toggle("hidden", !text); }

function loginMsg(user, pass) {
  const m = { t: "login", user, pass, invite: $("invite").value.trim() };
  if ($("agree").checked) m.accept_rules = true;
  return m;
}
function login(user, pass, remember) {
  if (!$("rulesrow").classList.contains("hidden") && !$("agree").checked) {
    $("loginerr").textContent = "Tick 'I agree to the rules' to make your account"; return;
  }
  S.creds = { user, pass, remember };
  S.kicked = false;
  $("loginerr").textContent = "";
  $("loginbtn").disabled = true;
  $("loginbtn").textContent = "Connecting...";
  if (S.ws && S.ws.readyState === 1) send(loginMsg(user, pass));
  else connect();
}

const H = {};                      // message type -> handler
function handle(m) { const f = H[m.t]; if (f) f(m); }

H.hello = (m) => {
  S.features = m.features || []; S.rules = m.rules || ""; S.contact = m.contact || "";
  if (S.creds) S.ws.send(JSON.stringify(loginMsg(S.creds.user, S.creds.pass)));
};
H.login_fail = (m) => {
  $("loginerr").textContent = m.reason;
  $("loginerr").classList.toggle("wait", !!m.pending);
  if (m.need_invite) { $("inviterow").classList.remove("hidden"); $("invite").focus(); }
  if (m.need_rules) { $("rulestext").textContent = m.rules || S.rules; $("rulesrow").classList.remove("hidden"); $("agree").focus(); }
  $("loginbtn").disabled = false; $("loginbtn").textContent = "Log in";
  S.creds = null; store.del("creds");
  showLogin();
};
H.login_ok = (m) => {
  S.me = m.user; S.admin = !!m.admin; S.connected = true; S.retry = 0; S.everConnected = true;
  S.features = m.features || S.features;
  S.rooms = m.rooms; S.colors = m.colors || {}; S.avatars = m.avatars || {}; S.decos = m.decos || {};
  S.users = {}; for (const u of m.users) S.users[u.name] = u;
  S.roles = m.roles || []; S.userRoles = m.user_roles || {}; S.perms = m.perms || []; S.privateRooms = m.private_rooms || {};
  S.pending = m.pending || []; S.signup = m.signup || "";
  S.blocked = m.blocked || []; S.reportCount = m.reports || 0;
  $("rulesrow").classList.add("hidden"); $("agree").checked = false;
  $("invite").value = "";
  if (S.creds.remember) store.set("creds", { user: S.creds.user, pass: S.creds.pass }); else store.del("creds");
  S.creds.user = m.user;
  const closed = closedDms();
  for (const name of m.dms || []) if (!closed.has(name) && name !== S.me && !S.dms.includes(name)) S.dms.push(name);
  S.loaded.clear();
  setStatus("");
  showApp();
  const last = store.get("last." + S.me, "");
  const ok = last && (S.rooms.includes(last) || last.startsWith("@") || last.startsWith("g:"));
  openConv(S.current && (S.rooms.includes(S.current) || !S.current.startsWith("#")) ? S.current : ok ? last : S.rooms[0], true);
  send({ t: "get_profile", user: S.me });
  if (V.chan) {                                                    // back in after a reconnect
    send({ t: "voice_join", channel: V.chan, muted: V.muted, deaf: V.deaf });
    for (const kind of Object.keys(VID.out)) { send({ t: "video_start", kind }); VID.out[kind].wantKey = true; }
    for (const w of VID.watching.values()) { newDecoder(w); send({ t: "video_watch", user: w.user, kind: w.kind }); }
  }
  if (m.registered) toast(`Welcome to Ember, ${S.me}! Your account is ready.`);
  if (S.pending.length) toast(`${S.pending.length} new account${S.pending.length > 1 ? "s are" : " is"} waiting for approval - ⚙ > Sign-ups`);
  if (S.reportCount && can("messages")) toast(`${S.reportCount} report${S.reportCount > 1 ? "s" : ""} waiting - ⚙ > Reports`);
};
H.web_token = (m) => { S.token = m.token; if (S.current) renderMessages(true); };
H.kicked = (m) => {
  S.kicked = true; S.creds = null; store.del("creds");
  if (S.ws) S.ws.close();
  showLogin(); $("loginerr").textContent = m.reason || "Disconnected";
};
H.blocked = (m) => { S.blocked = m.names || []; renderSide(); renderMessages(false, true); };
H.report_count = (m) => {
  if (m.count > S.reportCount && can("messages")) toast(`Someone reported something - ⚙ > Reports (${m.count})`);
  S.reportCount = m.count;
};
H.reports = (m) => { S.reports = m.reports || []; S.reportCount = m.count || 0; if (document.querySelector('[data-kind="reports"]')) reportsDialog(); };
H.filter = (m) => { const box = document.querySelector('[data-kind="filter"]'); if (box) { box.querySelector("textarea").value = m.words || ""; box.querySelector("select").value = m.mode || "mask"; } };
H.config = (m) => { S.rules = m.rules || S.rules; S.contact = m.contact ?? S.contact; S.giphy = m.giphy_key || ""; S.webUrl = m.web_url || ""; $("gifbtn").classList.toggle("hidden", !S.giphy); };
H.admin_changed = (m) => { S.admin = !!m.admin; toast(S.admin ? "You're an admin now" : "You're no longer an admin"); renderSide(); renderMe(); };
H.rooms = (m) => {
  S.rooms = m.rooms;
  if (m.private_rooms) S.privateRooms = m.private_rooms;
  if (S.pendingRoom && S.rooms.includes(S.pendingRoom)) { openConv(S.pendingRoom); S.pendingRoom = null; }
  else if (S.current.startsWith("#") && !S.rooms.includes(S.current)) openConv(S.rooms[0]);
  renderSide();
};
H.friends = (m) => { S.friends = m.friends; S.requests = m.requests; renderPeople(); };
H.groups = (m) => {
  S.groups = m.groups;
  if (S.current.startsWith("g:") && !group(S.current)) openConv(S.rooms[0]);
  renderSide(); renderHeader();
};
H.group_created = (m) => openConv("g:" + m.gid);
H.voice_state = (m) => { S.voice = m.channels; renderSide(); renderStage(); };
H.call_state = (m) => { S.calls[m.gid] = m.users; renderSide(); if (S.current === "g:" + m.gid) renderHeader(); if (V.chan === "g:" + m.gid) renderStage(); };
H.call_ring = (m) => { toast(`📞 ${m.from} started a call in ${m.name}`); notify(`${m.from} is calling`, m.name, "g:" + m.gid); };
H.user_join = (m) => { S.users[m.name] = m; noteAvatar(m); renderPeople(); };
H.user_leave = (m) => { delete S.users[m.name]; renderPeople(); };
H.user_update = (m) => {
  const old = m.old || m.name;
  if (old in S.users) { delete S.users[old]; S.users[m.name] = m; }
  if (m.color) S.colors[m.name] = m.color; else delete S.colors[m.name];
  if (old !== m.name) { delete S.colors[old]; delete S.avatars[old]; }
  noteAvatar(m);
  delete S.profiles[old]; delete S.profiles[m.name];
  if (m.name === S.me) send({ t: "get_profile", user: S.me });
  renderPeople(); renderMessages(false, true); renderMe();
};
H.renamed = (m) => {
  const old = S.me; S.me = m.name;
  if (S.creds) S.creds.user = m.name;
  const saved = store.get("creds"); if (saved) store.set("creds", { ...saved, user: m.name });
  toast(`You're now ${m.name}`);
  if (old !== m.name) renderMe();
};
H.profile_info = (m) => {
  S.profiles[m.name] = m;
  if ((S.decos[m.name] || "") !== (m.deco || "")) { noteAvatar({ name: m.name, deco: m.deco }); renderPeople(); renderMessages(false, true); } if (S.card && S.card.name.toLowerCase() === m.name.toLowerCase()) fillCard(m); };
H.history = (m) => setHistory(m.room, m.messages);
H.dm_history = (m) => setHistory("@" + m.with, m.messages);
H.group_history = (m) => setHistory("g:" + m.gid, m.messages);
H.msg = (m) => arrive(m.room, m);
H.dm = (m) => {
  const other = ci(m.from, S.me) ? m.to : m.from;
  const key = "@" + other;
  if (!S.dms.includes(other)) S.dms.unshift(other);
  const closed = closedDms(); if (closed.delete(other)) saveClosed(closed);
  arrive(key, { ...m, user: m.from });
};
H.group_msg = (m) => arrive("g:" + m.gid, m);
H.group_notice = (m) => arrive("g:" + m.gid, { kind: "event", text: m.text, ts: m.ts }, true);
H.msg_deleted = (m) => {
  for (const [key, msgs] of Object.entries(S.convs)) {
    const i = msgs.findIndex((x) => x.id === m.id);
    if (i >= 0) { msgs.splice(i, 1); if (key === S.current) renderMessages(false, true); }
  }
};
H.file_deleted = (m) => {
  for (const msgs of Object.values(S.convs)) for (const x of msgs) if (x.file && x.file.id === m.fid) x.file = { id: m.fid, deleted: true };
  renderMessages(false, true);
};
H.cleared = (m) => { S.convs[m.room] = [{ kind: "event", text: `${m.by} cleared this channel`, ts: Date.now() / 1000 }]; if (S.current === m.room) renderMessages(); };
H.announce = (m) => { for (const key of Object.keys(S.convs)) if (key.startsWith("#")) S.convs[key].push({ kind: "announce", ...m }); renderMessages(false); notify(`Announcement from ${m.from}`, m.text); };
H.notice = (m) => toast(m.msg);
H.error = (m) => toast(m.msg, true);
H.msg_edited = (m) => {
  for (const [key, msgs] of Object.entries(S.convs)) for (const x of msgs) {
    if (x.id === m.id) { x.text = m.text; x.edited = m.edited; if (key === S.current) renderMessages(false, true); }
    if (x.reply && x.reply.id === m.id) { x.reply.text = m.text.slice(0, 140); if (key === S.current) renderMessages(false, true); }
  }
};
H.reaction = (m) => {
  for (const [key, msgs] of Object.entries(S.convs)) for (const x of msgs) if (x.id === m.id) {
    x.reactions = x.reactions || {};
    if (m.users.length) x.reactions[m.emoji] = m.users; else delete x.reactions[m.emoji];
    if (key === S.current) renderMessages(false, true);
  }
};
H.typing = (m) => {
  (S.typing[m.conv] = S.typing[m.conv] || {})[m.user] = Date.now() + 6000;
  if (m.conv === S.current) showTyping();
};
H.roles = (m) => { S.roles = m.roles; S.userRoles = m.user_roles; renderPeople(); renderSide(); renderMessages(false, true); if (document.querySelector('[data-kind="roles"]')) rolesDialog(); };
H.perms = (m) => { S.perms = m.perms || []; renderSide(); };
H.pending = (m) => {
  const fresh = m.names.filter((n) => !S.pending.includes(n));
  S.pending = m.names;
  if (fresh.length) toast(`${fresh.join(", ")} would like an account - ⚙ > Sign-ups`);
  if (document.querySelector('[data-kind="signups"]')) fillSignups();
};
H.signup = (m) => { S.signup = m.mode; if (document.querySelector('[data-kind="signups"]')) fillSignups(); };
H.invites = (m) => { S.invites = m.invites; if (document.querySelector('[data-kind="signups"]')) fillSignups(); };
H.invite = (m) => { navigator.clipboard?.writeText(m.code).catch(() => { }); };
H.password_changed = () => {
  toast("Your password is changed");
  const saved = store.get("creds"); if (saved && S.newPass) store.set("creds", { ...saved, pass: S.newPass });
  if (S.creds && S.newPass) S.creds.pass = S.newPass;
  S.newPass = null;
};
H.muted = (m) => toast(`You've been muted${m.reason ? ": " + m.reason : ""}`, true);

function noteAvatar(u) {
  if ("av" in u) { if (u.av) S.avatars[u.name] = u.av; else delete S.avatars[u.name]; }
  if ("deco" in u) { if (u.deco) S.decos[u.name] = u.deco; else delete S.decos[u.name]; }
}

// ------------------------------------------------------------------ conversations
function group(key) { const gid = Number(String(key).slice(2)); return S.groups.find((g) => g.id === gid); }
function convName(key) {
  if (key.startsWith("#")) return key;
  if (key.startsWith("@")) return key.slice(1);
  const g = group(key); return g ? g.name : "Group";
}
function closedKey() { return `closed.${location.host}.${S.me}`; }
function closedDms() { return new Set(store.get(closedKey(), [])); }
function saveClosed(set) { store.set(closedKey(), [...set]); }

function openConv(key, force) {
  if (!key) return;
  if (key === S.current && !force) { closeDrawers(); return; }
  S.current = key;
  store.set("last." + S.me, key);
  delete S.unread[key];
  if (key.startsWith("@")) {
    const name = key.slice(1);
    if (!S.dms.includes(name)) S.dms.unshift(name);
    const closed = closedDms(); if (closed.delete(name)) saveClosed(closed);
  }
  if (!S.loaded.has(key)) {
    S.loaded.add(key);
    if (key.startsWith("#")) send({ t: "history", room: key });
    else if (key.startsWith("@")) send({ t: "dm_history", with: key.slice(1) });
    else send({ t: "group_history", gid: Number(key.slice(2)) });
  }
  closeDrawers();
  S.replyTo = null; if (S.editing) { S.editing = null; $("input").value = ""; } setCompose(null);
  renderSide(); renderHeader(); renderMessages(true); showTyping();
  updateTitle();
  if (window.matchMedia("(min-width: 821px)").matches) $("input").focus();
}
function openDm(name) { if (name && !ci(name, S.me)) openConv("@" + name); }

function setHistory(key, messages) {
  const live = (S.convs[key] || []).filter((m) => !m.id || !messages.some((x) => x.id === m.id));
  S.convs[key] = [...messages, ...live.filter((m) => m.kind)];
  if (key === S.current) renderMessages(true);
}
function arrive(key, m, quiet) {
  const list = S.convs[key] || (S.convs[key] = []);
  if (m.id && list.some((x) => x.id === m.id)) return;
  list.push(m);
  if (list.length > 500) list.splice(0, list.length - 500);
  const mine = m.user && ci(m.user, S.me);
  if (m.user && S.typing[key]) delete S.typing[key][m.user];
  if (key === S.current) showTyping();
  const mention = mentionsMe(m);
  if (isMuted(key) && !mention) quiet = true;
  if (key === S.current) {
    appendMessage(m);
    if (document.hidden && !mine && !quiet) { S.unread[key] = (S.unread[key] || 0) + 1; updateTitle(); }
  } else if (!mine && !quiet) {
    S.unread[key] = (S.unread[key] || 0) + 1;
    renderSide(); updateTitle();
  }
  if (!mine && !quiet && m.user) {
    if (!key.startsWith("#") || mention)
      if (document.hidden || key !== S.current) notify(`${m.user} ${key.startsWith("#") ? "in " + key : key.startsWith("g:") ? "in " + convName(key) : ""}`, m.text || (m.file ? m.file.name : ""), key);
  }
}
function mentionsMe(m) {
  if (!m.text || !m.user || ci(m.user, S.me) || m.kind) return false;
  for (const x of m.text.matchAll(MENTION_RE)) if (ci(x[1], S.me)) return true;
  if (/(?<![\w@])@(everyone|here)\b/.test(m.text)) return true;
  return !!(m.reply && m.reply.user && ci(m.reply.user, S.me));
}
function mutedKey() { return `muted.${SERVER.host || location.host}.${S.me}`; }
function mutedSet() { return new Set(store.get(mutedKey(), [])); }
function isMuted(key) { return mutedSet().has(key); }
function setChatMuted(key, on) {
  const m = mutedSet(); on ? m.add(key) : m.delete(key); store.set(mutedKey(), [...m]);
  if (on) delete S.unread[key];
  renderSide(); updateTitle();
}
function updateTitle() {
  const n = Object.values(S.unread).reduce((a, b) => a + b, 0);
  document.title = (n ? `(${n}) ` : "") + (S.current ? convName(S.current) + " - " : "") + "Ember";
}
function notify(title, body, key) {
  if (NATIVE) { nativeNotify(title, body, key); return; }
  if (!look().notify || !("Notification" in window) || Notification.permission !== "granted") return;
  try {
    const n = new Notification(title, { body: (body || "").slice(0, 200), icon: "icon.png", tag: key || "campfire" });
    n.onclick = () => { window.focus(); if (key) openConv(key); n.close(); };
  } catch { }
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && S.current && S.unread[S.current]) { delete S.unread[S.current]; updateTitle(); renderSide(); }
});

// ------------------------------------------------------------------ rendering: sidebar
function item(label, key, opts = {}) {
  const n = S.unread[key], muted = isMuted(key);
  return el("div", {
    class: "item" + (key === S.current ? " on" : "") + (n ? " unread" : "") + (muted ? " quiet" : ""), title: opts.title || label,
    "data-key": key,
    onclick: () => openConv(key), oncontextmenu: opts.menu,
  }, opts.icon || null, el("span", { class: "name", text: label }), opts.lock ? el("span", { class: "tag", title: opts.lock, text: "🔒" }) : null,
    muted ? el("span", { class: "tag", title: "Muted", text: "🔕" }) : null, n ? el("span", { class: "badge", text: n > 99 ? "99+" : n }) : null,
    opts.close ? el("span", { class: "x", title: "Close", text: "✕", onclick: (e) => { e.stopPropagation(); opts.close(); } }) : null);
}
function sectionHead(title, button) {
  return el("div", { class: "section" }, el("span", { text: title }), button || null);
}
function renderSide() {
  const side = $("side");
  const top = side.scrollTop;
  side.replaceChildren();
  side.append(el("div", { id: "brand" }, el("img", { src: "icon.png" }),
    el("div", {}, el("div", { class: "bn", text: "Ember" }),
      el("div", { class: "bh", text: S.connected ? `● ${Object.keys(S.users).length} online` : "Connecting..." }))));
  side.append(sectionHead("Channels", can("channels") ? el("button", { class: "icon", title: "Create a channel", text: "+", onclick: createRoom }) : null));
  for (const r of S.rooms) {
    const priv = S.privateRooms[r];
    side.append(item(r.slice(1), r, {
      icon: el("span", { class: "muted", text: "#" }), title: r, menu: (e) => roomMenu(e, r),
      lock: priv ? `Private: only ${S.roles.filter((x) => priv.includes(x.id)).map((x) => x.name).join(", ")} (and admins) can see it` : null,
    }));
  }
  if (S.voice.length) {
    side.append(sectionHead("Voice channels"));
    for (const v of S.voice) {
      const here = V.chan === v.name;
      side.append(el("div", { class: "item" + (here ? " on" : ""), title: here ? "You're here (click to leave)" : "Join voice", onclick: () => here ? leaveVoice() : joinVoice(v.name) },
        el("span", { text: "🔊" }), el("span", { class: "name", text: v.name })));
      for (const u of v.users) side.append(el("div", { class: "voiceuser", "data-voice-user": u.name }, avatar(u.name), u.name,
        u.muted ? " 🔇" : "", u.deaf ? " 🔕" : "", u.camera ? " 📷" : "", u.screen ? " 🖥" : ""));
    }
  }
  side.append(sectionHead("Group DMs", el("button", { class: "icon", title: "New group DM", text: "+", onclick: () => groupDialog() })));
  for (const g of S.groups) {
    const key = "g:" + g.id, call = (S.calls[g.id] || []).length;
    side.append(item(g.name, key, { icon: el("span", { text: call ? "🔊" : "👥" }), title: `${g.name} (${g.members.length} people)`, menu: (e) => muteMenu(e, key) }));
  }
  side.append(sectionHead("Direct messages"));
  for (const name of S.dms) {
    side.append(item(name, "@" + name, {
      icon: avatar(name), menu: (e) => muteMenu(e, "@" + name), close: () => {
        const closed = closedDms(); closed.add(name); saveClosed(closed);
        S.dms = S.dms.filter((n) => n !== name);
        if (S.current === "@" + name) openConv(S.rooms[0]); else renderSide();
      },
    }));
  }
  side.append(meBox());
  renderVoiceBar();
  side.scrollTop = top;
}
function muteMenu(e, key, extra = []) {
  e.preventDefault();
  const muted = isMuted(key);
  menu(e, [[muted ? "Unmute" : "Mute", () => setChatMuted(key, !muted)], ...extra]);
}
function roomMenu(e, room) {
  const extra = [];
  if (S.admin) extra.push(["Who can see it...", () => rolePicker(`Who can see ${room}`,
    "Tick roles to make the channel private to them (admins always see it). Nothing ticked: everyone sees it.",
    S.privateRooms[room] || [], (ids) => send({ t: "admin", cmd: "room_access", room, roles: ids }))]);
  if (can("channels")) {
    extra.push(["Clear history", () => { if (confirm(`Delete every message in ${room}?`)) send({ t: "admin", cmd: "clearhistory", room }); }, true]);
    if (room !== "#general") extra.push(["Delete channel", () => { if (confirm(`Delete the channel ${room}?`)) send({ t: "admin", cmd: "delroom", room }); }, true]);
  }
  muteMenu(e, room, extra);
}
function meBox() {
  const me = S.users[S.me] || {};
  return el("div", { id: "me" },
    avatar(S.me, false, { style: { cursor: "pointer" }, onclick: (e) => showCard(S.me, e) }),
    el("div", { class: "who" },
      el("div", { class: "nm", style: { color: userColor(S.me), fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis" } }, S.me, S.admin ? el("span", { class: "star", text: " " + ADMIN_BADGE }) : null),
      el("div", { class: "muted", style: { fontSize: ".78em", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }, text: playing(me) || me.status || (S.connected ? "Online" : "Offline") })),
    el("button", { class: "icon", title: "Settings", text: "⚙", onclick: settingsDialog }));
}
function renderMe() { const old = $("me"); if (old) old.replaceWith(meBox()); }

// ------------------------------------------------------------------ rendering: people
function playing(u) { return u && u.activity ? `🎮 Playing ${u.activity}` : ""; }
function playedFor(since) {
  const m = since ? Math.max(0, Math.floor((Date.now() / 1000 - since) / 60)) : 0;
  return m < 1 ? "just started" : m < 60 ? `for ${m} min` : `for ${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}
function person(name, opts = {}) {
  const u = S.users[name] || {};
  return el("div", {
    class: "person", title: [name, ...S.roles.filter((r) => (S.userRoles[name] || []).includes(r.id)).map((r) => r.name)].join(" · "),
    onclick: (e) => showCard(name, e), ondblclick: () => openDm(name),
    oncontextmenu: (e) => personMenu(e, name),
  }, avatar(name), el("div", { class: "who" },
    el("div", { class: "nm", style: { color: userColor(name) } }, name, (u.admin || opts.admin) ? el("span", { class: "star", text: " " + ADMIN_BADGE }) : null),
    (playing(u) || u.status || opts.sub) ? el("div", { class: "st" + (playing(u) ? " game" : ""), text: playing(u) || u.status || opts.sub }) : null), opts.right || null);
}
function renderPeople() {
  const bh = document.querySelector("#brand .bh");
  if (bh) bh.textContent = S.connected ? `● ${Object.keys(S.users).length} online` : "Connecting...";
  const p = $("people");
  const top = p.scrollTop;
  p.replaceChildren();
  const order = Object.fromEntries(sortedRoles().map((r, i) => [r.id, i]));
  const groupOf = (n) => { const r = topRole(n); return r ? [1, order[r.id], r.name] : S.users[n].admin ? [0, 0, "Admins"] : [2, 0, "Online"]; };
  const names = Object.keys(S.users).sort((a, b) => {
    const ga = groupOf(a), gb = groupOf(b);
    return (ga[0] - gb[0]) || (ga[1] - gb[1]) || a.localeCompare(b, undefined, { sensitivity: "base" });
  });
  if (!S.roles.length) {
    p.append(sectionHead(`Online — ${names.length}`));
    for (const n of names) p.append(person(n));
  } else {
    let last = null;
    for (const n of names) {
      const g = groupOf(n).join("|");
      if (g !== last) p.append(sectionHead(`${groupOf(n)[2]} — ${names.filter((x) => groupOf(x).join("|") === g).length}`));
      last = g;
      p.append(person(n));
    }
  }
  p.append(sectionHead("Friends", el("button", { class: "icon", title: "Add a friend", text: "+", onclick: addFriend })));
  if (S.requests.length) {
    for (const r of S.requests) p.append(el("div", { class: "request" }, avatar(r), el("span", { text: r }),
      el("button", { title: "Accept", text: "✓", onclick: () => send({ t: "friend_respond", user: r, accept: true }) }),
      el("button", { class: "flat", title: "Decline", text: "✕", onclick: () => send({ t: "friend_respond", user: r, accept: false }) })));
  }
  if (!S.friends.length && !S.requests.length) p.append(el("div", { class: "muted", style: { padding: "4px 8px", fontSize: ".85em" }, text: "No friends yet. Right-click someone > Add friend." }));
  for (const f of S.friends) p.append(person(f.name, { sub: f.online ? null : "Offline", right: el("span", { class: "dot" + (f.online ? "" : " off"), style: { marginLeft: "auto" } }) }));
  p.scrollTop = top;
}
function personMenu(e, name) {
  e.preventDefault();
  const friend = S.friends.some((f) => f.name === name);
  const items = [["View profile", () => showCard(name, e)]];
  if (!ci(name, S.me)) {
    items.push(["Message", () => openDm(name)]);
    items.push(friend ? ["Remove friend", () => send({ t: "friend_remove", user: name }), true] : ["Add friend", () => send({ t: "friend_request", to: name })]);
    const g = group(S.current);
    if (g && g.owner === S.me && g.members.includes(name)) items.push([`Remove from ${g.name}`, () => send({ t: "group_kick", gid: g.id, user: name }), true]);
    if (S.features.includes("safety")) {
      items.push(S.blocked.includes(name) ? ["Unblock", () => blockUser(name, false)] : ["Block", () => blockUser(name, true), true]);
      items.push(["Report...", () => reportDialog({ user: name }), true]);
    }
    if (S.admin) items.push(["Roles...", () => rolePicker(`Roles for ${name}`, "Tick the roles they should have.",
      S.userRoles[name] || [], (ids) => send({ t: "admin", cmd: "role_assign", user: name, roles: ids }))]);
    if (!(S.users[name] || {}).admin) {
      if (can("mute")) items.push(["Mute 10 minutes", () => send({ t: "admin", cmd: "mute", user: name, minutes: 10 }), true]);
      if (can("kick")) items.push(["Kick", () => send({ t: "admin", cmd: "kick", user: name }), true]);
      if (can("ban")) items.push(["Ban", () => { if (confirm(`Ban ${name}?`)) send({ t: "admin", cmd: "ban", user: name }); }, true]);
    }
  } else items.push(["Edit profile", settingsDialog]);
  menu(e, items);
}

// ------------------------------------------------------------------ rendering: header + messages
function renderHeader() {
  const key = S.current;
  const tools = $("headtools"); tools.replaceChildren();
  let title = convName(key), sub = "";
  if (key.startsWith("#")) sub = "";
  else if (key.startsWith("@")) {
    const u = S.users[key.slice(1)];
    sub = u ? (u.status || "Online") : "Offline";
  } else {
    const g = group(key);
    if (g) {
      sub = `${g.members.length} people: ${g.members.join(", ")}`;
      const call = S.calls[g.id] || [];
      if (call.length) sub = `🔊 in the call: ${call.map((u) => u.name).join(", ")} · ` + sub;
      const inCall = V.chan === key;
      tools.append(el("button", { class: inCall ? "danger" : "", title: inCall ? "Leave the call" : (call.length ? "Join the call" : "Start a call"),
        text: inCall ? "Leave call" : (call.length ? "📞 Join call" : "📞 Call"), onclick: () => inCall ? leaveVoice() : joinVoice(key) }));
      tools.append(el("button", { class: "icon", title: "Group options", text: "⋯", onclick: (e) => groupMenu(e, g) }));
    }
  }
  $("title").textContent = (key.startsWith("@") ? "@" : "") + title;
  $("subtitle").textContent = sub;
  $("input").placeholder = `Message ${key.startsWith("#") ? key : key.startsWith("@") ? "@" + title : title}`;
}

function follows(prev, m) {
  return prev && !prev.kind && !m.kind && !m.reply && prev.user === m.user && m.ts - prev.ts >= 0 && m.ts - prev.ts < 420;
}
function renderMessages(toBottom, keepScroll) {
  const box = $("msgs");
  if (!S.current) return;
  const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 30;
  const old = box.scrollTop;
  box.replaceChildren();
  const msgs = S.convs[S.current];
  if (!msgs) { box.append(el("div", { class: "empty", text: "Loading..." })); return; }
  if (!msgs.length) box.append(el("div", { class: "empty", text: `This is the start of ${S.current.startsWith("@") ? "your messages with " : ""}${convName(S.current)}.` }));
  let prev = null;
  for (const m of msgs) { box.append(messageEl(m, follows(prev, m))); prev = m; }
  if (toBottom || atBottom) { box.scrollTop = box.scrollHeight; stick = true; }
  else box.scrollTop = old;
  if (toBottom && look().animations) { box.classList.remove("fade"); void box.offsetWidth; box.classList.add("fade"); }
}
function appendMessage(m) {
  const box = $("msgs"), msgs = S.convs[S.current];
  const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 60;
  box.querySelector(".empty")?.remove();
  box.append(messageEl(m, follows(msgs[msgs.length - 2], m)));
  if (atBottom || ci(m.user || "", S.me)) box.scrollTop = box.scrollHeight;
}
function canDelete(m) {
  if (!m.id) return false;
  if (ci(m.user, S.me)) return true;
  if (S.current.startsWith("#")) return can("messages");
  const g = group(S.current); return !!(g && g.owner === S.me);
}
function messageEl(m, grouped) {
  if (m.kind === "event") return el("div", { class: "event", text: `${m.text} · ${clock(m.ts)}` });
  if (m.kind === "announce") return el("div", { class: "announce" }, el("b", { text: `📢 Announcement from ${m.from}` }), el("div", { class: "text", text: m.text }));
  const body = el("div", { class: "body" });
  if (m.reply) body.append(replyEl(m.reply));
  if (!grouped) body.append(el("div", {},
    el("span", { class: "nm", style: { color: userColor(m.user) }, text: m.user, onclick: (e) => showCard(m.user, e), oncontextmenu: (e) => personMenu(e, m.user) }),
    m.admin ? el("span", { class: "star", title: "Admin", text: " " + ADMIN_BADGE }) : null,
    el("span", { class: "when", text: when(m.ts) })));
  if (m.text) {
    const t = textEl(m.text, !m.file);
    if (m.edited) (t.classList.contains("text") ? t : t.querySelector(".text") || t).append(el("span", { class: "edited", title: "Edited " + when(m.edited), text: " (edited)" }));
    body.append(t);
  }
  if (m.file) body.append(fileEl(m.file));
  const reacts = Object.entries(m.reactions || {}).filter(([, users]) => users.length);
  if (reacts.length) body.append(el("div", { class: "reacts" }, reacts.map(([emoji, users]) => el("button", {
    class: "react" + (users.some((u) => ci(u, S.me)) ? " mine" : ""), title: users.join(", "),
    onclick: () => toggleReaction(m, emoji),
  }, emoji, " ", el("b", { text: users.length })))));
  const row = el("div", { class: "msg" + (grouped ? "" : " first") + (mentionsMe(m) ? " mentioned" : ""), "data-id": m.id },
    el("div", { class: "gut" }, grouped ? el("span", { class: "t", text: clock(m.ts) }) :
      avatar(m.user, true, { onclick: (e) => showCard(m.user, e) })), body);
  if (m.id && !m.kind) {
    row.addEventListener("contextmenu", (e) => { if (!e.target.closest("a, .nm")) { e.preventDefault(); messageMenu(e, m); } });
    longPress(row, (e) => messageMenu(e, m));
  }
  if (m.id && !m.kind) {
    const tools = el("div", { class: "tools" },
      el("button", { class: "icon", title: "Add a reaction", text: "😀", onclick: (e) => reactMenu(e, m) }),
      el("button", { class: "icon", title: "Reply", text: "↩", onclick: () => startReply(m) }));
    if (ci(m.user, S.me)) tools.append(el("button", { class: "icon", title: "Edit", text: "✏", onclick: () => startEdit(m) }));
    if (canDelete(m)) tools.append(el("button", { class: "icon", title: "Delete message", text: "🗑", onclick: () => deleteMsg(m) }));
    row.append(tools);
  }
  return row;
}
// press and hold on phones: the same menu as right-click
function longPress(node, fn) {
  let timer = null, start = null;
  node.addEventListener("touchstart", (e) => {
    const t = e.touches[0]; start = [t.clientX, t.clientY];
    timer = setTimeout(() => { timer = null; navigator.vibrate?.(15); fn({ clientX: start[0], clientY: start[1], preventDefault() { } }); }, 480);
  }, { passive: true });
  const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
  node.addEventListener("touchmove", (e) => { const t = e.touches[0]; if (start && Math.hypot(t.clientX - start[0], t.clientY - start[1]) > 10) cancel(); }, { passive: true });
  node.addEventListener("touchend", cancel);
  node.addEventListener("touchcancel", cancel);
}
function messageMenu(e, m) {
  const items = [["Reply", () => startReply(m)], ["Add reaction", () => reactMenu(e, m)]];
  if (ci(m.user, S.me)) items.push(["Edit message", () => startEdit(m)]);
  if (m.text) items.push(["Copy text", () => navigator.clipboard?.writeText(m.text).then(() => toast("Copied"))]);
  if (!ci(m.user, S.me) && S.features.includes("safety")) {
    items.push(["Report message...", () => reportDialog({ message: m }), true]);
    if (!S.blocked.includes(m.user)) items.push([`Block ${m.user}`, () => blockUser(m.user, true), true]);
  }
  if (canDelete(m)) items.push(["Delete message", () => deleteMsg(m), true]);
  menu(e, items);
}
function blockUser(name, on) {
  if (on && !confirm(`Block ${name}?\n\nYou won't see their messages, and they can't message you or send you friend requests. They aren't told.`)) return;
  send({ t: "block", user: name, on });
  if (on) { for (const k of Object.keys(S.convs)) S.convs[k] = S.convs[k].filter((x) => x.user !== name); renderMessages(false, true); }
}
const REPORT_REASONS = ["Harassment or bullying", "Hate", "Sexual content", "Violence or threats", "Spam or scam", "Something else"];
function reportDialog({ message, user }) {
  const who = message ? message.user : user;
  const pick = el("div", { class: "picklist" }, REPORT_REASONS.map((r, i) => el("label", { class: "row" },
    el("input", { type: "radio", name: "reason", value: r, checked: i === 0 }), r)));
  const more = el("textarea", { rows: 2, maxlength: 500, placeholder: "Anything else the moderators should know (optional)" });
  const bg = modal(message ? "Report message" : `Report ${who}`,
    el("div", { class: "muted", text: `Why are you reporting ${message ? "this message" : who}? The moderators see your report and what was said.` }),
    message ? el("div", { class: "quote reported", text: `${message.user}: ${(message.text || message.file?.name || "").slice(0, 200)}` }) : null,
    pick, more, el("div", { class: "btns" },
      el("button", { class: "flat", text: "Cancel", onclick: () => bg.remove() }),
      el("button", { class: "danger", text: "Send report", onclick: () => {
        let reason = pick.querySelector("input:checked").value;
        if (more.value.trim()) reason = (reason === "Something else" ? "" : reason + ": ") + more.value.trim();
        send(message ? { t: "report", id: message.id, reason } : { t: "report", user: who, reason });
        bg.remove();
      } })));
  bg.dataset.kind = "report";
}
function reportsDialog() {
  let bg = document.querySelector('[data-kind="reports"]');
  const list = el("div", { class: "picklist reports" }, S.reports.length ? S.reports.map((r) => el("div", { class: "rep" },
    el("div", {}, r.mid ? el("span", {}, "Message by ", el("b", { text: r.user }), r.conv.startsWith("#") ? ` in ${r.conv}` : r.conv ? " in a DM" : "")
      : el("span", {}, "The person ", el("b", { text: r.user }))),
    r.mid ? el("div", { class: "quote reported", text: r.text }) : null,
    el("div", { class: "muted", style: { fontSize: ".82em" }, text: `Reported by ${r.by} · ${r.reason || "no reason given"} · ${when(r.ts)}` }),
    el("div", { class: "row" },
      r.mid ? el("button", { class: "danger", text: "Delete the message", onclick: () => send({ t: "admin", cmd: "report_close", id: r.id, action: "delete" }) }) : null,
      el("button", { class: "flat", text: "Dismiss", onclick: () => send({ t: "admin", cmd: "report_close", id: r.id, action: "dismiss" }) }),
      can("ban") && r.user ? el("button", { class: "flat", text: "Ban them", onclick: () => { if (confirm(`Ban ${r.user}?`)) send({ t: "admin", cmd: "ban", user: r.user }); } }) : null)))
    : [el("div", { class: "muted", style: { padding: "8px" }, text: "Nothing to look at - no open reports" })]);
  if (bg) { bg.querySelector(".picklist.reports").replaceWith(list); return; }
  bg = modal("Reports", el("div", { class: "muted", text: "Act on reports quickly: delete what breaks the rules and ban people who keep doing it." }),
    list, el("div", { class: "btns" }, el("button", { text: "Close", onclick: () => bg.remove() })));
  bg.dataset.kind = "reports";
}
function filterDialog() {
  const words = el("textarea", { rows: 8, placeholder: "One word or phrase per line" });
  const mode = el("select", {}, el("option", { value: "mask", text: "Hide the word (b*******)" }), el("option", { value: "block", text: "Don't send the message at all" }));
  const bg = modal("Word filter", el("div", { class: "muted", text: "Words and phrases that can't be posted. Whole words only, capitals don't matter." }),
    words, mode, el("div", { class: "btns" }, el("button", { class: "flat", text: "Close", onclick: () => bg.remove() }),
      el("button", { text: "Save", onclick: () => send({ t: "admin", cmd: "filter_set", words: words.value, mode: mode.value }) })));
  bg.dataset.kind = "filter";
  send({ t: "admin", cmd: "filter_get" });
}
function rulesDialog(edit) {
  if (!edit) {
    const bg = modal("Rules and contact", el("div", { class: "rules", text: S.rules || "No rules set" }),
      el("div", { class: "muted", text: S.contact ? `Contact the moderators: ${S.contact}` : "To reach the moderators, report a message or a person (press and hold it > Report)." }),
      el("div", { class: "btns" }, el("button", { text: "Close", onclick: () => bg.remove() })));
    return;
  }
  const rules = el("textarea", { rows: 10 }); rules.value = S.rules;
  const contact = el("input", { placeholder: "e.g. you@example.com", value: S.contact || "" });
  const bg = modal("Rules and contact", el("div", { class: "muted", text: "New people agree to these rules before their account is made." }),
    rules, el("div", { class: "muted", text: "Contact, shown in the app (the app stores want one)" }), contact,
    el("div", { class: "btns" }, el("button", { class: "flat", text: "Cancel", onclick: () => bg.remove() }),
      el("button", { text: "Save", onclick: () => { send({ t: "admin", cmd: "rules_set", rules: rules.value, contact: contact.value }); bg.remove(); } })));
}
function blockedDialog() {
  const bg = modal("Blocked people", S.blocked.length ? el("div", { class: "picklist" }, S.blocked.map((n) => el("div", { class: "row pend" },
    el("span", { text: n, style: { flex: 1 } }), el("button", { class: "flat", text: "Unblock", onclick: () => { send({ t: "block", user: n, on: false }); bg.remove(); } }))))
    : el("div", { class: "muted", text: "You haven't blocked anyone. To block someone, press and hold (or right-click) them > Block." }),
    el("div", { class: "btns" }, el("button", { text: "Close", onclick: () => bg.remove() })));
}
function replyEl(r) {
  if (r.deleted) return el("div", { class: "quote" }, "↱ ", el("i", { text: "the original message was deleted" }));
  const text = (r.text || "").length > 90 ? r.text.slice(0, 87) + "..." : (r.text || "");
  return el("div", { class: "quote", title: "Jump to the message", onclick: () => jumpTo(r.id) }, "↱ ",
    el("b", { style: { color: userColor(r.user) }, text: "@" + r.user }), " ", el("span", { text }));
}
function jumpTo(id) {
  const row = $("msgs").querySelector(`.msg[data-id="${id}"]`);
  if (!row) { toast("That message is too far back", true); return; }
  row.scrollIntoView({ block: "center" });
  row.classList.add("flash"); setTimeout(() => row.classList.remove("flash"), 1500);
}
function toggleReaction(m, emoji) {
  const on = !((m.reactions || {})[emoji] || []).some((u) => ci(u, S.me));
  send({ t: "react", id: m.id, emoji, on });
}
function reactMenu(e, m) {
  e.stopPropagation(); closePops();
  const pop = el("div", { class: "pop menu quick" },
    el("div", { class: "row" }, QUICK_REACTIONS.map((emoji) => el("span", { class: "e", text: emoji, onclick: () => { closePops(); toggleReaction(m, emoji); } })),
      el("span", { class: "e more", title: "More emoji", text: "＋", onclick: () => { closePops(); picker("emoji"); S.reactTarget = m; } })));
  place(pop, e.clientX - 150, e.clientY - 50);
}
function setCompose(html) {
  const bar = $("composebar");
  if (!html) { bar.classList.add("hidden"); bar.querySelector(".what").replaceChildren(); return; }
  bar.querySelector(".what").replaceChildren(...html);
  bar.classList.remove("hidden");
}
function startReply(m) {
  S.editing = null; S.replyTo = m;
  const text = m.text || (m.file ? m.file.name : "");
  setCompose(["Replying to ", el("b", { style: { color: userColor(m.user) }, text: m.user }), " ",
    el("span", { class: "muted", text: text.length > 70 ? text.slice(0, 67) + "..." : text })]);
  $("input").focus();
}
function startEdit(m) {
  S.replyTo = null; S.editing = m;
  setCompose(["Editing your message ", el("span", { class: "muted", text: "- Enter to save, Esc to cancel" })]);
  const t = $("input"); t.value = m.text; grow(); t.focus(); t.selectionStart = t.selectionEnd = t.value.length;
}
function cancelCompose() {
  if (S.editing) { $("input").value = ""; grow(); }
  S.replyTo = null; S.editing = null; setCompose(null);
}
function editLast() {
  const msgs = S.convs[S.current] || [];
  for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].id && !msgs[i].kind && ci(msgs[i].user || "", S.me)) { startEdit(msgs[i]); return true; }
  return false;
}
function showTyping() {
  const now = Date.now(), here = S.typing[S.current] || {};
  const names = Object.entries(here).filter(([, until]) => until > now).map(([n]) => n);
  $("typing").textContent = !names.length ? "" : names.length === 1 ? `${names[0]} is typing...` :
    names.length <= 3 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} are typing...` : "Several people are typing...";
}
setInterval(() => { if (S.current) showTyping(); }, 1000);
function maybeTyping() {
  const text = $("input").value;
  if (!text || text.startsWith("/") || S.editing || !S.features.includes("typing")) return;
  if (Date.now() - S.typedAt >= 3000) { S.typedAt = Date.now(); send({ t: "typing", conv: S.current }); }
}
// @mention suggestions while typing
function mentionWord() {
  const t = $("input"), before = t.value.slice(0, t.selectionStart);
  const m = before.match(/(?:^|\s)@([A-Za-z0-9_-]{0,20})$/);
  return m ? { start: before.length - m[1].length - 1, word: m[1] } : null;
}
function updateMentions() {
  const box = $("mentions"), w = mentionWord();
  if (!w) { box.classList.add("hidden"); return; }
  const g = group(S.current);
  const all = new Set([...Object.keys(S.users), ...S.friends.map((f) => f.name), ...S.dms, ...(g ? g.members : [])]);
  all.delete(S.me);
  const q = w.word.toLowerCase();
  let hits = [...all].filter((n) => n.toLowerCase().startsWith(q))
    .sort((a, b) => ((a in S.users) ? 0 : 1) - ((b in S.users) ? 0 : 1) || a.localeCompare(b, undefined, { sensitivity: "base" }));
  if (S.current.startsWith("#")) for (const k of ["everyone", "here"]) if (k.startsWith(q)) hits.push(k);
  hits = hits.slice(0, 8);
  if (!hits.length) { box.classList.add("hidden"); return; }
  box.replaceChildren(...hits.map((n, i) => el("div", { class: "opt" + (i === 0 ? " on" : ""), "data-name": n,
    onmousedown: (e) => { e.preventDefault(); pickMention(n); } },
    ["everyone", "here"].includes(n) && !(n in S.users) ? el("span", { class: "av", style: { textAlign: "center" }, text: "@" }) : avatar(n),
    el("span", { style: { color: n in S.users ? userColor(n) : "" }, text: n }))));
  box.classList.remove("hidden");
}
function pickMention(name) {
  const t = $("input"), w = mentionWord();
  $("mentions").classList.add("hidden");
  if (!w) return;
  const pos = t.selectionStart, head = t.value.slice(0, w.start) + "@" + name + " ";
  t.value = head + t.value.slice(pos);
  t.selectionStart = t.selectionEnd = head.length;
  t.focus(); grow();
}
const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}(?:️|‍|\p{Emoji_Modifier}|\p{Extended_Pictographic})*\s*){1,6}$/u;
function textEl(text, mediaOk) {
  const div = el("div", { class: "text" + (EMOJI_ONLY.test(text.trim()) ? " jumbo" : "") });
  let last = 0, media = null;
  for (const match of text.matchAll(URL_RE)) {
    const url = match[0].replace(/[).,!?]+$/, "");
    div.append(...withMentions(text.slice(last, match.index)));
    div.append(el("a", { href: url, target: "_blank", rel: "noopener noreferrer", text: url }));
    last = match.index + url.length;
    if (mediaOk && !media) media = mediaFor(url);
  }
  div.append(...withMentions(text.slice(last)));
  if (media) {
    const frag = el("div");
    if (text.trim() !== media.src && text.trim() !== media.link) frag.append(div);
    frag.append(el("img", { class: "media", src: media.src, alt: "", loading: "lazy", referrerpolicy: "no-referrer", onclick: () => viewImage(media.src) }));
    return frag;
  }
  return div;
}
function withMentions(str) {
  const out = []; let last = 0;
  for (const m of str.matchAll(/(?<![\w@])@([A-Za-z0-9_-]{3,20})\b/g)) {
    const known = m[1] === "everyone" || m[1] === "here" || m[1] in S.users || ci(m[1], S.me) || S.friends.some((f) => ci(f.name, m[1]));
    if (!known) continue;
    out.push(str.slice(last, m.index), el("span", { class: "mention" + (ci(m[1], S.me) ? " me" : ""), text: m[0],
      onclick: (e) => m[1] !== "everyone" && m[1] !== "here" && showCard(m[1], e) }));
    last = m.index + m[0].length;
  }
  out.push(str.slice(last));
  return out;
}
function mediaFor(url) {
  let u; try { u = new URL(url); } catch { return null; }
  if (IMAGE_EXT.test(u.pathname)) return { src: url, link: url };
  if (u.hostname.endsWith("giphy.com") && u.pathname.includes("/gifs/")) {
    const id = u.pathname.replace(/\/$/, "").split("/").pop().split("-").pop();
    if (id) return { src: `https://media.giphy.com/media/${id}/giphy.gif`, link: url };
  }
  return null;
}
function fileEl(f) {
  if (f.deleted || !f.name) return el("div", { class: "deleted", text: "(file deleted)" });
  if (!S.token) return el("div", { class: "muted", text: f.name });
  if (IMAGE_EXT.test(f.name) && f.size < 40 * 1024 * 1024) {
    const src = fileUrl(f);
    return el("img", { class: "media", src, alt: f.name, title: `${f.name} (${human(f.size)})`, loading: "lazy", onclick: () => viewImage(src) });
  }
  if (VIDEO_EXT.test(f.name)) return el("div", {}, el("video", { class: "media", src: fileUrl(f), controls: true, preload: "metadata" }), fileCard(f));
  if (AUDIO_EXT.test(f.name)) return el("div", {}, el("audio", { src: fileUrl(f), controls: true, preload: "none", style: { marginTop: "4px", maxWidth: "100%" } }));
  return fileCard(f);
}
function fileCard(f) {
  return el("div", { class: "filecard" }, el("span", { class: "fi", text: "📄" }),
    el("div", {}, el("div", { class: "fn", text: f.name }), el("div", { class: "muted", style: { fontSize: ".85em" }, text: human(f.size) })),
    el("a", { href: fileUrl(f, true), download: f.name }, el("button", { class: "flat", text: "Download" })));
}
function viewImage(src) {
  const v = el("div", { id: "viewer", onclick: () => v.remove() }, el("img", { src, alt: "" }));
  document.body.append(v);
}
function deleteMsg(m) {
  if (!confirm("Delete this message? Everyone stops seeing it" + (m.file ? ", and the file is removed from the server." : "."))) return;
  send({ t: "delete_msg", id: m.id });
}

// ------------------------------------------------------------------ sending
function sendText(text, extra = {}) {
  const key = S.current;
  if (key.startsWith("#")) return send({ t: "msg", room: key, text, ...extra });
  if (key.startsWith("g:")) return send({ t: "group_msg", gid: Number(key.slice(2)), text, ...extra });
  return send({ t: "dm", to: key.slice(1), text, ...extra });
}
function shortcodes(text) {
  if (!EMOJI) return text;
  return text.replace(/:([a-z0-9_+\-]{1,40}):/gi, (all, code) => EMOJI.codes[code.toLowerCase()] || all);
}
function submit() {
  const input = $("input");
  let text = input.value.trim();
  if (!$("mentions").classList.contains("hidden")) { const on = $("mentions").querySelector(".on"); if (on) { pickMention(on.dataset.name); return; } }
  if (S.editing) {
    const m = S.editing; S.editing = null; setCompose(null);
    if (text && text !== m.text) send({ t: "edit_msg", id: m.id, text: shortcodes(text) });
    else if (!text && !m.file) deleteMsg(m);
    input.value = ""; grow();
    return;
  }
  if (!text) return;
  if (text.startsWith("/") && !text.startsWith("//")) { if (command(text)) { input.value = ""; grow(); } return; }
  if (text.startsWith("//")) text = text.slice(1);
  if (text.length > 2000) { toast("Message too long (max 2000 characters)", true); return; }
  const extra = S.replyTo && S.replyTo.id ? { reply_to: S.replyTo.id } : {};
  if (sendText(shortcodes(text), extra)) { input.value = ""; grow(); S.replyTo = null; setCompose(null); }
}
function command(text) {
  const [cmd, ...rest] = text.slice(1).split(" ");
  const arg = rest.join(" ").trim(), c = cmd.toLowerCase();
  const [first, ...more] = arg.split(" "), tail = more.join(" ").trim();
  if ((c === "join" || c === "room") && arg) {
    const room = (arg.startsWith("#") ? arg : "#" + arg).toLowerCase();
    if (S.rooms.includes(room)) openConv(room);
    else if (can("channels")) { S.pendingRoom = room; send({ t: "create_room", room }); }
    else toast("You aren't allowed to create channels", true);
  } else if (["dm", "msg", "w"].includes(c) && first) {
    if (tail) send({ t: "dm", to: first, text: tail });
    openDm(first);
  } else if (c === "friend" && arg) send({ t: "friend_request", to: arg });
  else if (["nick", "name", "username"].includes(c) && arg) send({ t: "rename", name: arg });
  else if (S.admin && ["kick", "ban", "unban", "unmute", "resetpass"].includes(c) && first) {
    send(c === "resetpass" ? { t: "admin", cmd: c, user: first, password: tail } : { t: "admin", cmd: c, user: first, reason: tail });
  } else if (S.admin && c === "mute" && first) {
    const mins = parseFloat(more[0]); send({ t: "admin", cmd: "mute", user: first, minutes: isNaN(mins) ? 0 : mins, reason: isNaN(mins) ? tail : more.slice(1).join(" ") });
  } else if (S.admin && c === "announce" && arg) send({ t: "admin", cmd: "announce", text: arg });
  else if (S.admin && c === "clear" && S.current.startsWith("#")) { if (confirm(`Delete every message in ${S.current}?`)) send({ t: "admin", cmd: "clearhistory", room: S.current }); }
  else if (S.admin && c === "delroom" && S.current.startsWith("#")) { if (confirm(`Delete the channel ${S.current}?`)) send({ t: "admin", cmd: "delroom", room: S.current }); }
  else {
    toast("Commands: /join #room · /dm name message · /friend name · /nick newname" +
      (S.admin ? " · admins: /kick /ban /unban /mute name [minutes] /unmute /announce /clear /delroom /resetpass" : "") +
      " · start with // to send a /");
    return false;
  }
  return true;
}
function grow() { const t = $("input"); t.style.height = "auto"; t.style.height = Math.min(t.scrollHeight, window.innerHeight * 0.4) + "px"; }

// ------------------------------------------------------------------ uploads (straight to the server over HTTP)
function uploadFiles(files) {
  for (const f of files) {
    if (!f.size) { toast(`${f.name} is empty`, true); continue; }
    if (f.size > MAX_FILE) { toast(`${f.name} is bigger than 5 GB`, true); continue; }
    upload(f, S.current);
  }
}
function upload(file, conv) {
  const name = file.name || `pasted-${new Date().toISOString().replace(/[:.]/g, "-")}.png`;
  const bar = el("progress", { max: 1, value: 0 }), label = el("span", { text: "0%" });
  const xhr = new XMLHttpRequest();
  const row = el("div", { class: "up" }, el("span", { text: `⬆ ${name}` }), bar, label,
    el("button", { class: "icon", title: "Cancel", text: "✕", onclick: () => { xhr.abort(); row.remove(); } }));
  $("uploads").append(row);
  const q = new URLSearchParams({ t: S.token, conv, name });
  xhr.open("POST", SERVER.api("/upload?" + q.toString()));
  xhr.upload.onprogress = (e) => { if (e.lengthComputable) { bar.value = e.loaded / e.total; label.textContent = `${Math.floor(100 * e.loaded / e.total)}% of ${human(e.total)}`; } };
  xhr.onload = () => {
    row.remove();
    if (xhr.status !== 200) { let msg = "Upload failed"; try { msg = JSON.parse(xhr.responseText).error || msg; } catch { } toast(`${name}: ${msg}`, true); }
  };
  xhr.onerror = () => { row.remove(); toast(`${name}: the upload was interrupted`, true); };
  xhr.send(file);
}

// ------------------------------------------------------------------ popups
function closePops() { document.querySelectorAll(".pop").forEach((p) => p.remove()); S.card = null; S.reactTarget = null; }
// a pop-up that grew after it was placed (a picture loaded): move it back up onto the screen
function keepOnScreen(pop) {
  const r = pop.getBoundingClientRect();
  if (r.bottom > innerHeight - 8) pop.style.top = Math.max(8, innerHeight - r.height - 8) + "px";
}
function place(pop, x, y) {
  document.body.append(pop);
  const r = pop.getBoundingClientRect();
  pop.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + "px";
  pop.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + "px";
}
document.addEventListener("mousedown", (e) => { if (!e.target.closest(".pop") && !e.target.closest("#emojibtn,#gifbtn")) closePops(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { closePops(); $("modalbg")?.remove(); $("viewer")?.remove(); } });

function menu(e, items) {
  closePops();
  const m = el("div", { class: "pop menu" }, items.map(([label, fn, bad]) => el("div", { class: bad ? "bad" : "", text: label, onclick: () => { closePops(); fn(); } })));
  place(m, e.clientX, e.clientY);
}

function showCard(name, e, preview) {
  e && e.stopPropagation && e.stopPropagation();
  closePops();
  const card = el("div", { class: "pop card" });
  S.card = { name, el: card, preview };
  fillCard(S.profiles[name] || { name, ...(S.users[name] || {}), online: name in S.users });
  const r = e && e.currentTarget && e.currentTarget.getBoundingClientRect ? e.currentTarget.getBoundingClientRect() : null;
  let x = e ? e.clientX + 12 : 100, y = e ? e.clientY - 40 : 100;
  if (r && e.currentTarget.closest("#people")) x = r.left - 312;       // beside the list
  place(card, x, y);
  send({ t: "get_profile", user: name });
}
function fillCard(info) {
  const card = S.card.el, name = info.name;
  if (S.card.preview) info = { ...info, ...S.card.preview };
  S.card.name = name;
  const color = userColor(name);
  const theme = (info.theme || "").split(",").filter(Boolean);
  card.style.background = theme.length === 2 ? `linear-gradient(180deg, ${theme[0]}, ${theme[1]})` : "";
  const bannerSrc = info.banner_src !== undefined ? info.banner_src : bannerUrl(info.bn);
  const deco = "deco" in info ? info.deco : S.decos[name];
  const fx = el("canvas", { class: "fx" });
  card.replaceChildren(
    el("div", { class: "banner" + (bannerSrc ? " pic" : ""), style: { background: info.banner_color || shade(S.colors[name] || nameColor(name), 0.6) } },
      bannerSrc ? el("img", { src: bannerSrc, alt: "", onload: () => keepOnScreen(card) }) : null),
    el("div", { class: "cavw" }, el("img", { class: "cav", src: avatarUrl(name), alt: "" }), deco ? el("img", { class: "deco", src: `deco/${deco}.svg`, alt: "" }) : null),
    el("div", { class: "in" },
      el("div", { class: "cname", style: { color } }, name, info.admin ? el("span", { class: "star", style: { fontSize: ".7em" }, text: ` ${ADMIN_BADGE} Admin` }) : null),
      info.status ? el("div", { class: "muted", text: info.status }) : null,
      info.activity ? el("div", { class: "game", text: `🎮 Playing ${info.activity} · ${playedFor(info.activity_since)}` }) : null,
      el("h4", { text: "About me" }),
      info.bio ? textEl(info.bio, false) : el("div", { class: "muted", style: { fontStyle: "italic" }, text: "Nothing here yet" }),
      el("h4", { text: "Member since" }),
      el("div", { text: info.joined ? new Date(info.joined * 1000).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }) : "..." }),
      "online" in info ? el("div", { class: "muted", style: { marginTop: "6px" } },
        info.online ? el("span", { style: { color: "var(--good)" }, text: "● " }) : null, info.online ? "Online" : "Offline",
        info.voice ? ` · 🔊 in ${info.voice}` : "") : null,
      el("div", { class: "btns" }, ...(ci(name, S.me) ? [el("button", { class: "flat", text: "Edit profile", onclick: () => { closePops(); settingsDialog(); } })] : [
        el("button", { text: "Message", onclick: () => { closePops(); openDm(name); } }),
        info.friend === false ? el("button", { class: "flat", text: "Add friend", onclick: () => { send({ t: "friend_request", to: name }); closePops(); } }) : null,
      ]))), fx);
  startEffect(fx, info.effect);
}

// ------------------------------------------------------------------ emoji + GIF picker
let EMOJI = null;
async function loadEmoji() {
  if (EMOJI) return EMOJI;
  const r = await fetch(SERVER.api("/emoji.json"));
  const data = await r.json();
  data.codes = { ...data.aliases };
  for (const [e, n] of Object.entries(data.names)) if (n) data.codes[n.toLowerCase().replace(/[\s-]+/g, "_").replace(/[^a-z0-9_+]/g, "")] ??= e;
  EMOJI = data;
  return data;
}
async function picker(tab) {
  if ($("picker")) { const same = $("picker").dataset.tab === tab; closePops(); if (same) return; }
  closePops();
  const p = el("div", { id: "picker", class: "pop", "data-tab": tab });
  const search = el("input", { placeholder: tab === "gif" ? "Search GIPHY" : "Search emoji" });
  const cats = el("div", { class: "cats" }), grid = el("div", { class: "grid" + (tab === "gif" ? " gifs" : "") });
  p.append(el("div", { class: "tabs" },
    el("button", { class: tab === "emoji" ? "on" : "", text: "Emoji", onclick: () => { closePops(); picker("emoji"); } }),
    S.giphy ? el("button", { class: tab === "gif" ? "on" : "", text: "GIFs", onclick: () => { closePops(); picker("gif"); } }) : null), search);
  if (tab === "emoji") p.append(cats);
  p.append(grid);
  if (tab === "gif") p.append(el("div", { class: "credit", text: "Powered by GIPHY" }));
  const btn = $("emojibtn").getBoundingClientRect();
  place(p, btn.right - 370, btn.top - 410);
  search.focus();
  if (tab === "emoji") {
    const data = await loadEmoji();
    const show = (list) => {
      grid.replaceChildren(...list.map((e) => el("span", { class: "e", title: data.names[e] || "", text: e, onclick: () => insert(e) })));
    };
    const recent = store.get("recentEmoji", []);
    const names = Object.keys(data.categories);
    const tabs = (recent.length ? ["Recent", ...names] : names);
    const pick = (c) => {
      [...cats.children].forEach((b) => b.classList.toggle("on", b.dataset.c === c));
      show(c === "Recent" ? recent : data.categories[c]);
    };
    for (const c of tabs) cats.append(el("button", { title: c, "data-c": c, text: c === "Recent" ? "🕒" : (data.icons[c] || c[0]), onclick: () => pick(c) }));
    pick(tabs[0]);
    search.oninput = () => {
      const q = search.value.trim().toLowerCase();
      if (!q) { pick(tabs[0]); return; }
      const out = [];
      for (const list of Object.values(data.categories)) for (const e of list) if ((data.names[e] || "").toLowerCase().includes(q)) out.push(e);
      show(out.slice(0, 300));
    };
  } else {
    let timer = null;
    const load = async (q) => {
      const url = `https://api.giphy.com/v1/gifs/${q ? "search" : "trending"}?api_key=${encodeURIComponent(S.giphy)}&limit=30&rating=pg-13${q ? "&q=" + encodeURIComponent(q) : ""}`;
      try {
        const r = await fetch(url); const data = await r.json();
        grid.replaceChildren(...(data.data || []).map((g) => el("img", {
          src: (g.images.fixed_width || g.images.downsized).url, alt: g.title, loading: "lazy",
          onclick: () => { sendText(g.images.original.url.split("?")[0]); closePops(); },
        })));
        if (!(data.data || []).length) grid.replaceChildren(el("div", { class: "muted", text: q ? "No GIFs found" : "GIF search isn't working right now" }));
      } catch { grid.replaceChildren(el("div", { class: "muted", text: "Couldn't reach GIPHY" })); }
    };
    load("");
    search.oninput = () => { clearTimeout(timer); timer = setTimeout(() => load(search.value.trim()), 350); };
  }
}
function insert(text) {
  if (S.reactTarget) {
    const m = S.reactTarget; S.reactTarget = null; closePops(); toggleReaction(m, text);
    const recent = store.get("recentEmoji", []).filter((e) => e !== text);
    recent.unshift(text); store.set("recentEmoji", recent.slice(0, 32));
    return;
  }
  const t = $("input");
  const a = t.selectionStart ?? t.value.length, b = t.selectionEnd ?? t.value.length;
  t.value = t.value.slice(0, a) + text + t.value.slice(b);
  t.selectionStart = t.selectionEnd = a + text.length;
  t.focus(); grow();
  const recent = store.get("recentEmoji", []).filter((e) => e !== text);
  recent.unshift(text); store.set("recentEmoji", recent.slice(0, 32));
}

// ------------------------------------------------------------------ dialogs
function modal(title, ...content) {
  $("modalbg")?.remove();
  const bg = el("div", { id: "modalbg", onmousedown: (e) => { if (e.target === bg) bg.remove(); } },
    el("div", { class: "modal" }, el("h2", { text: title }), ...content));
  document.body.append(bg);
  return bg;
}
function createRoom() {
  const name = prompt("New channel name (letters, numbers, _ or -):");
  if (!name) return;
  const room = (name.startsWith("#") ? name : "#" + name).toLowerCase().trim();
  S.pendingRoom = room;
  if (S.admin && S.roles.length) rolePicker(`Private channel?`, "Tick roles to make it private to them, or leave everything unticked so everyone can see it.",
    [], (ids) => send({ t: "create_room", room, roles: ids }), "Create");
  else send({ t: "create_room", room });
}
function rolePicker(title, text, chosen, done, okText = "Save") {
  if (!S.roles.length) { toast(S.admin ? "Make roles first: ⚙ > Roles" : "There are no roles yet", true); return; }
  const list = el("div", { class: "picklist" }, sortedRoles().map((r) => el("label", {},
    el("input", { type: "checkbox", value: r.id, checked: chosen.includes(r.id) }),
    el("span", { class: "swatch small", style: { background: r.color || "var(--muted)" } }), r.name)));
  const bg = modal(title, el("div", { class: "muted", text }), list, el("div", { class: "btns" },
    el("button", { class: "flat", text: "Cancel", onclick: () => bg.remove() }),
    el("button", { text: okText, onclick: () => { done([...list.querySelectorAll("input:checked")].map((i) => Number(i.value))); bg.remove(); } })));
}
function rolesDialog(keep) {
  const prev = document.querySelector('[data-kind="roles"]'); const was = keep ?? (prev ? Number(prev.dataset.sel || 0) || null : null);
  let sel = S.roles.find((r) => r.id === was) || null;
  const list = el("div", { class: "picklist roles" });
  const name = el("input", { maxlength: 32, placeholder: "Role name, e.g. Mods" });
  const color = el("input", { type: "color", value: "#e67e22" });
  let colorSet = false; color.oninput = () => { colorSet = true; };
  const checks = Object.entries(PERM_LABELS).map(([k, label]) => el("label", { class: "row" }, el("input", { type: "checkbox", value: k }), label));
  const members = el("div", { class: "muted", style: { fontSize: ".85em" } });
  const del = el("button", { class: "danger", text: "Delete role" });
  const show = (r) => {
    sel = r; bg.dataset.sel = r ? r.id : "";
    list.querySelectorAll(".opt").forEach((o) => o.classList.toggle("on", r && Number(o.dataset.id) === r.id));
    name.value = r ? r.name : ""; color.value = (r && r.color) || "#e67e22"; colorSet = !!(r && r.color);
    for (const c of checks) c.firstChild.checked = !!(r && r.perms.includes(c.firstChild.value));
    const who = r ? Object.entries(S.userRoles).filter(([, ids]) => ids.includes(r.id)).map(([n]) => n) : [];
    members.textContent = r ? (who.length ? "Has it: " + who.join(", ") : "Nobody has it yet - right-click someone > Roles...") : "A new role";
    del.classList.toggle("hidden", !r);
  };
  for (const r of sortedRoles()) list.append(el("div", { class: "opt", "data-id": r.id, onclick: () => show(r) },
    el("span", { class: "swatch small", style: { background: r.color || "var(--muted)" } }), r.name));
  if (!S.roles.length) list.append(el("div", { class: "muted", style: { padding: "6px" }, text: "No roles yet" }));
  const bg = modal("Roles", el("div", { class: "muted", text: "Roles colour people's names, group them in the Online list and let them help run the server. Higher in the list = shown first." }),
    list, el("button", { class: "flat", text: "+ New role", onclick: () => show(null) }),
    el("div", { class: "row" }, name, color), ...checks, members,
    el("div", { class: "btns" }, del, el("button", { class: "flat", text: "Close", onclick: () => bg.remove() }),
      el("button", { text: "Save role", onclick: () => {
        if (!name.value.trim()) { toast("Give the role a name", true); return; }
        send({ t: "admin", cmd: "role_save", id: sel ? sel.id : null, name: name.value.trim(), color: colorSet ? color.value : "",
          perms: checks.filter((c) => c.firstChild.checked).map((c) => c.firstChild.value) });
      } })));
  bg.dataset.kind = "roles";
  del.onclick = () => { if (sel && confirm(`Delete the role ${sel.name}?`)) { send({ t: "admin", cmd: "role_delete", id: sel.id }); sel = null; } };
  show(sel);
}
const SIGNUP_MODES = [["open", "Anyone can make an account"], ["approval", "An admin approves new accounts (an invite code skips this)"], ["invite", "Only people with an invite code"]];
function signupsDialog() {
  const bg = modal("Sign-ups and invites", el("div", { id: "signupbody" }),
    el("div", { class: "btns" }, el("button", { text: "Close", onclick: () => bg.remove() })));
  bg.dataset.kind = "signups";
  fillSignups();
  send({ t: "admin", cmd: "invite_list" });
}
function fillSignups() {
  const box = $("signupbody"); if (!box) return;
  const mode = el("select", { disabled: !S.admin }, SIGNUP_MODES.map(([k, label]) => el("option", { value: k, selected: k === S.signup, text: label })));
  mode.onchange = () => send({ t: "admin", cmd: "signup_mode", mode: mode.value });
  const uses = el("input", { type: "number", min: 1, max: 100, value: 1, style: { width: "70px" } });
  const days = el("input", { type: "number", min: 0, max: 365, value: 7, style: { width: "70px" } });
  box.replaceChildren(
    el("h3", { text: "Who can make an account" }), mode,
    el("h3", { text: "Waiting for approval" }),
    S.pending.length ? el("div", { class: "picklist" }, S.pending.map((n) => el("div", { class: "row pend" }, el("span", { text: n, style: { flex: 1 } }),
      el("button", { text: "Approve", onclick: () => send({ t: "admin", cmd: "approve", user: n }) }),
      el("button", { class: "danger", text: "Turn down", onclick: () => { if (confirm(`Turn down ${n}? Their account is removed.`)) send({ t: "admin", cmd: "deny", user: n }); } }))))
      : el("div", { class: "muted", text: "Nobody is waiting" }),
    el("h3", { text: "Invite codes" }),
    el("div", { class: "muted", style: { fontSize: ".85em" }, text: "Someone new types the code under the password box. A code lets them in straight away." }),
    S.invites.length ? el("div", { class: "picklist" }, S.invites.map((inv) => {
      const left = inv.max_uses - inv.uses;
      return el("div", { class: "row inv" }, el("code", { text: inv.code }),
        el("span", { class: "muted", style: { flex: 1, fontSize: ".85em" }, text: `${left} use${left !== 1 ? "s" : ""} left, ${inv.expires ? "until " + new Date(inv.expires * 1000).toLocaleDateString() : "never expires"}` }),
        el("button", { class: "flat", text: "Copy", onclick: () => { navigator.clipboard?.writeText(inv.code); toast("Copied " + inv.code); } }),
        el("button", { class: "flat", text: "Remove", onclick: () => send({ t: "admin", cmd: "invite_revoke", code: inv.code }) }));
    })) : el("div", { class: "muted", text: "No codes yet" }),
    el("div", { class: "row" }, "Uses", uses, "Days (0 = never expires)", days,
      el("button", { text: "Make a code", onclick: () => send({ t: "admin", cmd: "invite_create", uses: Number(uses.value) || 1, days: Number(days.value) || 0 }) })));
}
function addFriend() {
  const name = prompt("Friend's username:");
  if (name && name.trim()) send({ t: "friend_request", to: name.trim() });
}
function knownPeople(exclude = []) {
  const set = new Set([...Object.keys(S.users), ...S.friends.map((f) => f.name), ...S.dms]);
  set.delete(S.me); exclude.forEach((n) => set.delete(n));
  return [...set].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}
function peoplePicker(names) {
  const list = el("div", { class: "picklist" }, names.length ? names.map((n) => el("label", {}, el("input", { type: "checkbox", value: n }), avatar(n), n)) :
    el("div", { class: "muted", style: { padding: "6px" }, text: "Nobody online yet - type names below" }));
  const extra = el("input", { placeholder: "Or type usernames, separated by commas" });
  const chosen = () => [...new Set([...list.querySelectorAll("input:checked")].map((i) => i.value)
    .concat(extra.value.split(",").map((s) => s.trim()).filter(Boolean)))];
  return { list, extra, chosen };
}
function groupDialog() {
  const name = el("input", { placeholder: "Group name (optional)", maxlength: 50 });
  const pp = peoplePicker(knownPeople());
  const bg = modal("New group DM", el("div", { class: "muted", text: `Up to ${GROUP_MAX} people, including you.` }), name, pp.list, pp.extra,
    el("div", { class: "btns" }, el("button", { class: "flat", text: "Cancel", onclick: () => bg.remove() }),
      el("button", {
        text: "Create group", onclick: () => {
          const members = pp.chosen();
          if (!members.length) { toast("Pick at least one person", true); return; }
          send({ t: "group_create", name: name.value.trim(), members }); bg.remove();
        },
      })));
  name.focus();
}
function groupMenu(e, g) {
  const items = [
    ["Add people", () => {
      const pp = peoplePicker(knownPeople(g.members));
      const bg = modal(`Add people to ${g.name}`, pp.list, pp.extra, el("div", { class: "btns" },
        el("button", { class: "flat", text: "Cancel", onclick: () => bg.remove() }),
        el("button", { text: "Add", onclick: () => { const users = pp.chosen(); if (users.length) send({ t: "group_add", gid: g.id, users }); bg.remove(); } })));
    }],
    ["Members", () => {
      const bg = modal(`${g.name} — ${g.members.length} people`, el("div", { class: "picklist" }, g.members.map((n) =>
        person(n, { sub: n === g.owner ? "Owner" : null, right: g.owner === S.me && n !== S.me ? el("button", { class: "flat", style: { marginLeft: "auto" }, text: "Remove", onclick: (ev) => { ev.stopPropagation(); send({ t: "group_kick", gid: g.id, user: n }); bg.remove(); } }) : null }))),
        el("div", { class: "btns" }, el("button", { text: "Close", onclick: () => bg.remove() })));
    }],
    ["Rename", () => { const n = prompt("New group name:", g.name); if (n && n.trim()) send({ t: "group_rename", gid: g.id, name: n.trim() }); }],
    ["Leave group", () => { if (confirm(`Leave ${g.name}?`)) send({ t: "group_leave", gid: g.id }); }, true],
  ];
  const r = e.currentTarget.getBoundingClientRect();
  menu({ clientX: r.left - 120, clientY: r.bottom + 4, preventDefault() { } }, items);
}

function settingsDialog() {
  closePops();
  const l = look(), me = S.users[S.me] || {}, prof = S.profiles[S.me] || {};
  let avatarData = null, color = S.colors[S.me] || "";
  const preview = el("img", { class: "av", style: { width: "64px", height: "64px" }, src: avatarUrl(S.me) });
  const fileIn = el("input", { type: "file", accept: "image/png,image/jpeg,image/gif,image/webp,image/bmp", class: "hidden" });
  fileIn.onchange = async () => {
    const f = fileIn.files[0]; if (!f) return;
    try { avatarData = await encodeAvatar(f); preview.src = "data:image;base64," + avatarData; }
    catch (err) { toast(err.message, true); }
  };
  const swatch = el("span", { class: "swatch", style: { background: color || nameColor(S.me) } });
  const colorIn = el("input", { type: "color", value: color || nameColor(S.me), class: "hidden" });
  colorIn.oninput = () => { color = colorIn.value; swatch.style.background = color; };
  swatch.onclick = () => colorIn.click();
  const status = el("input", { maxlength: 80, placeholder: "e.g. playing Minecraft", value: me.status || "" });
  const bio = el("textarea", { maxlength: MAX_BIO, rows: 3, placeholder: "A few words for your profile card" });
  bio.value = prof.bio || "";
  const count = el("span", { class: "muted", style: { fontSize: ".8em" }, text: `${bio.value.length}/${MAX_BIO}` });
  bio.oninput = () => { count.textContent = `${bio.value.length}/${MAX_BIO}`; };
  // profile style
  const start = { banner_color: prof.banner_color || "", theme: prof.theme || "", deco: S.decos[S.me] || "", effect: prof.effect || "" };
  const style = { ...start, banner: null };                       // banner: null unchanged, "" removed, base64 new
  const bannerState = el("span", { class: "muted", text: prof.bn ? "picture set" : "no picture" });
  const bannerIn = el("input", { type: "file", accept: "image/png,image/jpeg,image/gif,image/webp", class: "hidden" });
  bannerIn.onchange = async () => {
    const f = bannerIn.files[0]; if (!f) return;
    try { style.banner = await encodeBanner(f); bannerState.textContent = "new picture (save to use it)"; }
    catch (err) { toast(err.message, true); }
  };
  const bannerColor = el("input", { type: "color", value: start.banner_color || shade(S.colors[S.me] || nameColor(S.me), 0.6) });
  bannerColor.oninput = () => { style.banner_color = bannerColor.value; };
  const [t1, t2] = (start.theme || "#3b2a5c,#1e3a5c").split(",");
  const theme1 = el("input", { type: "color", value: t1 }), theme2 = el("input", { type: "color", value: t2 });
  theme1.oninput = theme2.oninput = () => { style.theme = `${theme1.value},${theme2.value}`; };
  const decoPick = el("div", { class: "decopick" }, DECORATIONS.map(([key, label]) => {
    const b = el("button", { class: key === style.deco ? "on" : "", title: label, onclick: () => {
      style.deco = key; decoPick.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b)); } },
    el("span", { class: "avw" }, el("img", { class: "av", src: avatarUrl(S.me), alt: "" }), key ? el("img", { class: "deco", src: `deco/${key}.svg`, alt: "" }) : null), label);
    return b;
  }));
  const effectSel = el("select", {}, EFFECTS.map(([key, label]) => el("option", { value: key, selected: key === style.effect, text: label })));
  effectSel.onchange = () => { style.effect = effectSel.value; };
  const pendingStyle = () => {
    const out = { banner_color: style.banner_color, theme: style.theme, deco: style.deco, effect: style.effect };
    if (style.banner !== null) out.banner_src = style.banner ? "data:image;base64," + style.banner : "";
    return out;
  };
  const theme = el("select", {}, THEMES.map((t) => el("option", { value: t, selected: t === l.theme, text: t })));
  const size = el("select", {}, ["Small", "Normal", "Large", "Extra"].map((t) => el("option", { value: t, selected: t === l.size, text: t === "Extra" ? "Extra large" : t })));
  const accent = el("input", { type: "color", value: l.accent || getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#5865f2" });
  let accentSet = !!l.accent;
  accent.oninput = () => { accentSet = true; };
  const anim = el("input", { type: "checkbox", checked: l.animations });
  const notif = el("input", { type: "checkbox", checked: l.notify && "Notification" in window && Notification.permission === "granted" });
  const bg = modal("Settings",
    el("h3", { text: "Profile (everyone sees this)" }),
    el("div", { class: "row" }, preview, el("button", { class: "flat", text: "Choose image or GIF...", onclick: () => fileIn.click() }),
      el("button", { class: "flat", text: "Remove", onclick: () => { avatarData = ""; preview.src = "avatar.png"; } }), fileIn),
    el("div", { class: "muted", style: { fontSize: ".82em" }, text: "PNG, JPG or an animated GIF up to 1 MB. Bigger GIFs: the Ember app shrinks them for you." }),
    el("div", { class: "row" }, "Name colour", swatch, colorIn, el("button", { class: "flat", text: "Default", onclick: () => { color = ""; swatch.style.background = nameColor(S.me); } })),
    el("label", {}, "Status"), status,
    el("label", {}, "About me ", count), bio,
    el("h3", { text: "Profile style" }),
    el("div", { class: "row" }, "Banner", el("button", { class: "flat", text: "Choose image or GIF...", onclick: () => bannerIn.click() }),
      el("button", { class: "flat", text: "Remove", onclick: () => { style.banner = ""; bannerState.textContent = "no picture"; } }), bannerIn, bannerState),
    el("div", { class: "row" }, "Banner colour", bannerColor, el("button", { class: "flat", text: "Default", onclick: () => { style.banner_color = ""; } }),
      "Card colours", theme1, theme2, el("button", { class: "flat", text: "Default", onclick: () => { style.theme = ""; } })),
    el("label", {}, "Avatar decoration"), decoPick,
    el("div", { class: "row" }, "Profile effect", effectSel,
      el("button", { class: "flat", text: "Preview my profile", onclick: (e) => showCard(S.me, e, pendingStyle()) })),
    el("h3", { text: "Appearance (just this browser)" }),
    el("div", { class: "row" }, "Theme", theme, "Text size", size),
    el("div", { class: "row" }, "Accent colour", accent, el("button", { class: "flat", text: "Theme default", onclick: () => { accentSet = false; } })),
    el("label", { class: "row" }, anim, "Fade when switching chats"),
    el("label", { class: "row" }, notif, "Desktop notifications for DMs, groups and @mentions"),
    el("h3", { text: "Account" }),
    el("div", { class: "row" }, el("button", { class: "flat", text: "Change username", onclick: () => { const n = prompt("New username:", S.me); if (n && n.trim() && n.trim() !== S.me) send({ t: "rename", name: n.trim() }); } }),
      el("button", { class: "flat", text: "Change password", onclick: () => passwordDialog() }),
      el("button", { class: "danger", text: "Log out", onclick: () => { bg.remove(); logout(); } })),
    el("div", { class: "row" }, el("button", { class: "flat", text: "Blocked people", onclick: () => blockedDialog() }),
      el("button", { class: "flat", text: "Rules and contact", onclick: () => rulesDialog(false) })),
    el("div", { class: "row" }, el("button", { class: "danger outline", text: "Delete account...", onclick: () => deleteAccountDialog() })),
    (can("approve") || can("messages")) ? el("h3", { text: "Running the server" }) : null,
    (can("approve") || can("messages")) ? el("div", { class: "row wrap" },
      can("messages") ? el("button", { class: "flat", text: `Reports${S.reportCount ? ` (${S.reportCount})` : ""}`, onclick: () => { send({ t: "admin", cmd: "reports" }); reportsDialog(); } }) : null,
      can("approve") ? el("button", { class: "flat", text: `Sign-ups and invites${S.pending.length ? ` (${S.pending.length})` : ""}`, onclick: () => signupsDialog() }) : null,
      S.admin ? el("button", { class: "flat", text: "Roles", onclick: () => rolesDialog() }) : null,
      S.admin ? el("button", { class: "flat", text: "Word filter", onclick: () => filterDialog() }) : null,
      S.admin ? el("button", { class: "flat", text: "Rules and contact", onclick: () => rulesDialog(true) }) : null) : null,
    el("div", { class: "btns" }, el("button", { class: "flat", text: "Cancel", onclick: () => bg.remove() }),
      el("button", {
        text: "Save", onclick: async () => {
          if (notif.checked && "Notification" in window && Notification.permission !== "granted") {
            try { await Notification.requestPermission(); } catch { }
          }
          store.set("look", { theme: theme.value, size: size.value, accent: accentSet ? accent.value : "", animations: anim.checked, notify: notif.checked });
          applyLook();
          if (avatarData !== null) send({ t: "avatar", data: avatarData });
          const prof2 = {};
          if (color !== (S.colors[S.me] || "")) prof2.color = color;
          if (status.value.trim() !== (me.status || "")) prof2.status = status.value.trim();
          if (bio.value.trim() !== (prof.bio || "").trim()) prof2.bio = bio.value.trim();
          for (const k of ["banner_color", "theme", "deco", "effect"]) if (style[k] !== start[k]) prof2[k] = style[k];
          if (style.banner !== null) send({ t: "banner", data: style.banner });
          if (Object.keys(prof2).length) send({ t: "profile", ...prof2 });
          bg.remove(); renderSide(); renderPeople(); renderMessages(false, true);
        },
      })));
}
function passwordDialog() {
  const old = el("input", { type: "password", placeholder: "Current password", autocomplete: "current-password" });
  const nw = el("input", { type: "password", placeholder: "New password", autocomplete: "new-password" });
  const again = el("input", { type: "password", placeholder: "New password again", autocomplete: "new-password" });
  const bg = modal("Change password", old, nw, again, el("div", { class: "btns" },
    el("button", { class: "flat", text: "Cancel", onclick: () => bg.remove() }),
    el("button", { text: "Change", onclick: () => {
      if (nw.value !== again.value) { toast("The two new passwords don't match", true); return; }
      if (nw.value.length < 4) { toast("The new password must be at least 4 characters", true); return; }
      S.newPass = nw.value;
      send({ t: "change_password", old: old.value, new: nw.value }); bg.remove();
    } })));
  old.focus();
}
function deleteAccountDialog() {
  const pw = el("input", { type: "password", placeholder: "Your password", autocomplete: "current-password" });
  const bg = modal("Delete account", el("div", { text: `Delete the account ${S.me} for good? Your profile, friends and roles are removed and you're logged out. Messages you sent stay, shown as a deleted user. This can't be undone.` }),
    pw, el("div", { class: "btns" }, el("button", { class: "flat", text: "Cancel", onclick: () => bg.remove() }),
      el("button", { class: "danger", text: "Delete my account", onclick: () => { send({ t: "delete_account", password: pw.value }); bg.remove(); } })));
  pw.focus();
}
async function encodeBanner(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const b64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) {
    if (buf.length > 1400 * 1024) throw new Error(`That GIF is ${human(buf.length)} - banners can be 1.4 MB at most (the Ember app can shrink it).`);
    return b64(buf);
  }
  const img = await createImageBitmap(file);
  const W = 600, H = 212, s = Math.max(W / img.width, H / img.height);
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  c.getContext("2d").drawImage(img, (W - img.width * s) / 2, (H - img.height * s) / 2, img.width * s, img.height * s);
  const blob = await new Promise((res) => c.toBlob(res, "image/jpeg", 0.9));
  return b64(new Uint8Array(await blob.arrayBuffer()));
}
async function encodeAvatar(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const isGif = buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46;
  const b64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
  if (isGif) {
    if (buf.length > MAX_AVATAR) throw new Error(`That GIF is ${human(buf.length)} - avatars can be 1 MB at most (the Ember app can shrink it).`);
    return b64(buf);
  }
  const img = await createImageBitmap(file);
  const side = Math.min(img.width, img.height), c = document.createElement("canvas");
  c.width = c.height = 128;
  c.getContext("2d").drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 128, 128);
  const blob = await new Promise((res) => c.toBlob(res, "image/png"));
  return b64(new Uint8Array(await blob.arrayBuffer()));
}

// ------------------------------------------------------------------ screens
function showLogin() {
  $("app").classList.add("hidden"); $("login").classList.remove("hidden");
  $("loginbtn").disabled = false; $("loginbtn").textContent = "Log in";
  document.title = "Ember";
}
function showApp() {
  $("login").classList.add("hidden"); $("app").classList.remove("hidden");
  renderSide(); renderPeople();
  loadEmoji().catch(() => { });          // for :shortcodes: in messages
}
function logout() {
  leaveVoice(true);
  S.creds = null; S.kicked = true; store.del("creds");
  S.convs = {}; S.dms = []; S.current = ""; S.unread = {}; S.token = "";
  if (S.ws) S.ws.close();
  $("pass").value = "";
  showLogin();
}
function closeDrawers() { document.body.classList.remove("show-side", "show-people"); }

// ------------------------------------------------------------------ voice chat
// The same audio as the desktop app: 48 kHz mono Opus, one 20 ms packet per voice_data message.
// Needs https (browsers only give the microphone to secure pages) and WebCodecs.
const V = {
  chan: "", muted: store.get("voice.muted", false), deaf: false, ctx: null, mic: null, capture: null,
  player: null, encoder: null, decoders: new Map(), speaking: new Map(), sentAt: 0, ts: 0,
  threshold: store.get("voice.threshold", -50), stats: { sent: 0, got: 0, played: 0 },
};
function voiceProblem() {
  if (!window.isSecureContext) return "Voice chat only works on the https website" + (S.webUrl ? `: ${S.webUrl}` : " (set up https in the server window)");
  if (!("AudioEncoder" in window) || !("AudioDecoder" in window)) return "This browser can't do voice chat yet - try Chrome, Edge or Firefox";
  if (!navigator.mediaDevices?.getUserMedia) return "This browser doesn't allow a microphone here";
  return "";
}
async function joinVoice(chan) {
  const why = voiceProblem();
  if (why) { toast(why, true); return; }
  if (V.chan === chan) return;
  if (V.chan) leaveVoice(true);
  try { await startAudio(); }
  catch (e) {
    stopAudio();
    toast(e.name === "NotAllowedError" ? "Ember needs microphone permission for voice chat (check the address bar)" : `Couldn't start voice: ${e.message}`, true);
    return;
  }
  V.chan = chan;
  send({ t: "voice_join", channel: chan, muted: V.muted, deaf: V.deaf });
  renderSide(); renderVoiceBar(); renderHeader();
  nativeCall(true, chan);
}
function leaveVoice(quiet) {
  if (!V.chan) return;
  stopAllVideo();
  send({ t: "voice_leave" });
  V.chan = "";
  stopAudio();
  nativeCall(false);
  if (!quiet) { renderSide(); renderVoiceBar(); renderHeader(); }
}
async function startAudio() {
  V.ctx = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
  await V.ctx.audioWorklet.addModule("voice-worklet.js");
  V.player = new AudioWorkletNode(V.ctx, "cf-player", { numberOfInputs: 0, outputChannelCount: [1] });
  V.player.connect(V.ctx.destination);
  const dev = store.get("voice.mic", "");
  V.mic = await navigator.mediaDevices.getUserMedia({
    audio: { deviceId: dev ? { ideal: dev } : undefined, channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const src = V.ctx.createMediaStreamSource(V.mic);
  V.capture = new AudioWorkletNode(V.ctx, "cf-capture", { numberOfOutputs: 1, outputChannelCount: [1] });
  const sink = V.ctx.createGain(); sink.gain.value = 0;          // keeps the capture running
  src.connect(V.capture); V.capture.connect(sink); sink.connect(V.ctx.destination);
  V.encoder = new AudioEncoder({
    output: (chunk) => {
      const bytes = new Uint8Array(chunk.byteLength); chunk.copyTo(bytes);
      let bin = ""; for (const b of bytes) bin += String.fromCharCode(b);
      if (S.ws && S.ws.readyState === 1 && V.chan) { S.ws.send(JSON.stringify({ t: "voice_data", d: btoa(bin) })); V.stats.sent++; }
    },
    error: (e) => console.warn("voice encoder", e),
  });
  V.encoder.configure({ codec: "opus", sampleRate: 48000, numberOfChannels: 1, bitrate: 32000, opus: { frameDuration: 20000 } });
  V.capture.port.onmessage = (e) => micFrame(e.data);
  if (V.ctx.state === "suspended") await V.ctx.resume();
}
function stopAudio() {
  try { V.mic?.getTracks().forEach((t) => t.stop()); } catch { }
  try { V.encoder?.close(); } catch { }
  for (const d of V.decoders.values()) try { d.close(); } catch { }
  V.decoders.clear(); V.speaking.clear();
  try { V.ctx?.close(); } catch { }
  Object.assign(V, { ctx: null, mic: null, capture: null, player: null, encoder: null });
}
function micFrame(pcm) {
  let sum = 0; for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i];
  const db = 10 * Math.log10(sum / pcm.length + 1e-12);
  const now = performance.now();
  if (db > V.threshold) V.sentAt = now;                         // talking (with a short hangover, like the app)
  const talking = !V.muted && now - V.sentAt < 350;
  setSpeaking(S.me, talking);
  if (!talking || !V.encoder || V.encoder.state !== "configured") return;
  V.ts += 20000;
  const data = new AudioData({ format: "f32", sampleRate: 48000, numberOfFrames: pcm.length, numberOfChannels: 1, timestamp: V.ts, data: pcm });
  V.encoder.encode(data);
  data.close();
}
function voiceData(m) {
  if (!V.ctx || V.deaf || !m.u || !m.d) return;
  V.stats.got++;
  let dec = V.decoders.get(m.u);
  if (!dec) {
    const user = m.u;
    dec = new AudioDecoder({
      output: (ad) => {
        const pcm = new Float32Array(ad.numberOfFrames);
        ad.copyTo(pcm, { planeIndex: 0, format: "f32-planar" });
        ad.close();
        V.player?.port.postMessage({ user, pcm }, [pcm.buffer]);
        V.stats.played++;
      },
      error: (e) => { console.warn("voice decoder", e); V.decoders.delete(user); },
    });
    dec.configure({ codec: "opus", sampleRate: 48000, numberOfChannels: 1 });
    dec.ts = 0;
    V.decoders.set(user, dec);
  }
  const bin = atob(m.d), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  dec.ts += 20000;
  try { dec.decode(new EncodedAudioChunk({ type: "key", timestamp: dec.ts, data: bytes })); } catch (e) { console.warn(e); }
  setSpeaking(m.u, true);
}
function setSpeaking(name, on) {
  const now = performance.now();
  if (on) V.speaking.set(name, now);
}
setInterval(() => {                 // green rings for whoever spoke in the last 300 ms
  const now = performance.now();
  document.querySelectorAll("[data-voice-user]").forEach((e) => {
    const t = V.speaking.get(e.dataset.voiceUser);
    e.classList.toggle("talking", !!t && now - t < 300);
  });
}, 150);
function setMuted(on) {
  V.muted = on; store.set("voice.muted", on);
  if (V.chan) send({ t: "voice_status", muted: V.muted, deaf: V.deaf });
  renderVoiceBar();
}
function setDeaf(on) {
  V.deaf = on;
  if (on) V.player?.port.postMessage({ clear: true });
  if (V.chan) send({ t: "voice_status", muted: V.muted, deaf: V.deaf });
  renderVoiceBar();
}
function voiceLabel(chan) { return chan.startsWith("g:") ? (group(chan)?.name || "Group call") : chan; }
function renderVoiceBar() {
  let bar = $("voicebar");
  if (!V.chan) { bar?.remove(); return; }
  const fresh = el("div", { id: "voicebar" },
    el("div", { class: "vinfo" }, el("div", { class: "vgood", text: "● Voice connected" }), el("div", { class: "muted", text: voiceLabel(V.chan) })),
    el("button", { class: "icon" + (V.muted ? " on" : ""), title: V.muted ? "Unmute" : "Mute", text: V.muted ? "🔇" : "🎙", onclick: () => setMuted(!V.muted) }),
    el("button", { class: "icon" + (V.deaf ? " on" : ""), title: V.deaf ? "Undeafen" : "Deafen", text: V.deaf ? "🔕" : "🎧", onclick: () => setDeaf(!V.deaf) }),
    el("button", { class: "icon" + (VID.out.camera ? " live" : ""), title: VID.out.camera ? "Turn camera off" : "Turn camera on", text: "📷", onclick: () => VID.out.camera ? stopVideo("camera") : startVideo("camera") }),
    navigator.mediaDevices?.getDisplayMedia ? el("button", { class: "icon" + (VID.out.screen ? " live" : ""), title: VID.out.screen ? "Stop sharing your screen" : "Share your screen", text: "🖥", onclick: () => VID.out.screen ? stopVideo("screen") : startVideo("screen") }) : null,
    el("button", { class: "icon hang", title: "Leave voice", text: "☎", onclick: () => leaveVoice() }));
  if (bar) bar.replaceWith(fresh); else $("me")?.before(fresh);
}
H.voice_joined = (m) => { V.chan = m.channel; renderSide(); renderVoiceBar(); };
H.voice_left = (m) => { if (V.chan) { stopAllVideo(true); V.chan = ""; stopAudio(); nativeCall(false); renderStage(); renderSide(); renderVoiceBar(); renderHeader(); } if (m.reason) toast(m.reason); };
H.voice_data = voiceData;
window.addEventListener("beforeunload", () => { if (V.chan) send({ t: "voice_leave" }); });

// ------------------------------------------------------------------ camera + screen sharing
// The same video as the desktop app: VP8 frames over the chat connection (video_data). The
// server only sends a stream to people who asked to watch it, starting from a keyframe.
const VIDEO = {
  camera: { w: 640, h: 360, fps: 15, bitrate: 600000 },
  screen: { "720p": { w: 1280, h: 720 }, "1080p": { w: 1920, h: 1080 }, fps: 15 },
};
const VID = { out: {}, watching: new Map(), tiles: new Map(), stats: { sent: 0, got: 0, shown: 0 } };
function videoProblem(kind) {
  if (!V.chan) return "Join a voice channel or call first";
  if (!window.isSecureContext) return "Camera and screen sharing only work on the https website";
  if (!("VideoEncoder" in window) || !("VideoDecoder" in window)) return "This browser can't do video yet - try Chrome or Edge";
  if (kind === "screen" && !navigator.mediaDevices?.getDisplayMedia) return "This browser can't share its screen (phones usually can't)";
  return "";
}
async function startVideo(kind) {
  const why = videoProblem(kind);
  if (why) { toast(why, true); return; }
  if (VID.out[kind]) return;
  let stream;
  try {
    if (kind === "camera") {
      const dev = store.get("video.camera", "");
      stream = await navigator.mediaDevices.getUserMedia({ video: { deviceId: dev ? { ideal: dev } : undefined, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } });
    } else {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: VIDEO.screen.fps } }, audio: false });
    }
  } catch (e) {
    if (e.name !== "NotAllowedError" || kind === "camera") toast(e.name === "NotAllowedError" ? "Ember needs camera permission (check the address bar)" : `Couldn't start: ${e.message}`, true);
    return;
  }
  const track = stream.getVideoTracks()[0];
  const video = el("video", { muted: true, playsinline: true, autoplay: true });
  video.muted = true; video.srcObject = stream;
  await video.play().catch(() => { });
  const canvas = document.createElement("canvas"), g = canvas.getContext("2d", { alpha: false });
  const out = { kind, stream, track, video, canvas, encoder: null, w: 0, h: 0, ts: 0, lastKey: 0, wantKey: true, timer: null };
  VID.out[kind] = out;
  track.addEventListener("ended", () => stopVideo(kind));          // the browser's own "Stop sharing"
  send({ t: "video_start", kind });
  const fps = kind === "camera" ? VIDEO.camera.fps : VIDEO.screen.fps;
  out.timer = setInterval(() => videoTick(out, g), 1000 / fps);
  renderVoiceBar(); renderStage();
}
function fitSize(srcW, srcH, maxW, maxH) {
  const s = Math.min(1, maxW / srcW, maxH / srcH);
  return [Math.max(16, Math.round(srcW * s / 2) * 2), Math.max(16, Math.round(srcH * s / 2) * 2)];   // even sizes for VP8
}
function videoTick(out, g) {
  const v = out.video;
  if (!v.videoWidth || !S.ws || S.ws.readyState !== 1) return;
  const lim = out.kind === "camera" ? VIDEO.camera : VIDEO.screen[store.get("video.screenSize", "720p")] || VIDEO.screen["720p"];
  const [w, h] = fitSize(v.videoWidth, v.videoHeight, lim.w, lim.h);
  if (w !== out.w || h !== out.h || !out.encoder) {                // new size: new encoder, starting with a keyframe
    try { out.encoder?.close(); } catch { }
    out.w = w; out.h = h; out.canvas.width = w; out.canvas.height = h; out.wantKey = true;
    const fps = out.kind === "camera" ? VIDEO.camera.fps : VIDEO.screen.fps;
    const bitrate = out.kind === "camera" ? VIDEO.camera.bitrate : Math.round((w * h > 1e6 ? 3000000 : 1500000) * fps / 15);
    out.encoder = new VideoEncoder({
      output: (chunk) => {
        const bytes = new Uint8Array(chunk.byteLength); chunk.copyTo(bytes);
        let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        if (S.ws && S.ws.readyState === 1) { S.ws.send(JSON.stringify({ t: "video_data", kind: out.kind, d: btoa(bin), k: chunk.type === "key" })); VID.stats.sent++; }
      },
      error: (e) => { console.warn("video encoder", e); out.encoder = null; },
    });
    out.encoder.configure({ codec: "vp8", width: w, height: h, bitrate, framerate: fps, latencyMode: "realtime" });
  }
  if (out.encoder.encodeQueueSize > 2 || S.ws.bufferedAmount > 1.5e6) { out.wantKey = true; return; }   // falling behind: skip
  out.g = g;
  g.drawImage(v, 0, 0, w, h);
  const now = performance.now();
  const key = out.wantKey || now - out.lastKey > 4000;
  out.ts += Math.round(1e6 / (out.kind === "camera" ? VIDEO.camera.fps : VIDEO.screen.fps));
  const frame = new VideoFrame(out.canvas, { timestamp: out.ts });
  try { out.encoder.encode(frame, { keyFrame: key }); if (key) { out.lastKey = now; out.wantKey = false; } }
  finally { frame.close(); }
}
function stopVideo(kind, quiet) {
  const out = VID.out[kind];
  if (!out) return;
  delete VID.out[kind];
  clearInterval(out.timer);
  try { out.encoder?.close(); } catch { }
  out.stream.getTracks().forEach((t) => t.stop());
  if (!quiet) send({ t: "video_stop", kind });
  renderVoiceBar(); renderStage();
}
function stopAllVideo(quiet) {
  for (const kind of Object.keys(VID.out)) stopVideo(kind, quiet);
  for (const key of [...VID.watching.keys()]) unwatch(key, true);
}

// ---- watching
function streamsHere() {
  if (!V.chan) return [];
  const users = V.chan.startsWith("g:") ? (S.calls[Number(V.chan.slice(2))] || []) : (S.voice.find((c) => c.name === V.chan)?.users || []);
  const out = [];
  for (const u of users) for (const kind of ["camera", "screen"]) if (u[kind]) out.push({ user: u.name, kind, key: `${u.name}/${kind}` });
  return out;
}
function watch(user, kind) {
  const key = `${user}/${kind}`;
  if (VID.watching.has(key) || ci(user, S.me)) return;
  const w = { user, kind, decoder: null, ready: false };
  VID.watching.set(key, w);
  newDecoder(w);
  send({ t: "video_watch", user, kind });
  renderStage();
}
function newDecoder(w) {
  try { w.decoder?.close(); } catch { }
  w.ready = false;
  w.decoder = new VideoDecoder({
    output: (frame) => {
      const tile = VID.tiles.get(`${w.user}/${w.kind}`);
      const c = tile && tile.querySelector("canvas");
      if (c) {
        if (c.width !== frame.displayWidth || c.height !== frame.displayHeight) { c.width = frame.displayWidth; c.height = frame.displayHeight; }
        c.getContext("2d").drawImage(frame, 0, 0);
        tile.classList.add("live");
        VID.stats.shown++;
      }
      frame.close();
    },
    error: (e) => {                                              // start over from the next keyframe
      console.warn("video decoder", e);
      newDecoder(w);
      send({ t: "video_watch", user: w.user, kind: w.kind });
    },
  });
  w.decoder.configure({ codec: "vp8", optimizeForLatency: true });
}
function unwatch(key, quiet) {
  const w = VID.watching.get(key);
  if (!w) return;
  VID.watching.delete(key);
  try { w.decoder.close(); } catch { }
  if (!quiet && S.connected) send({ t: "video_unwatch", user: w.user, kind: w.kind });
}
function videoData(m) {
  const w = VID.watching.get(`${m.u}/${m.kind}`);
  if (!w || !m.d || w.decoder.state !== "configured") return;
  if (!w.ready && !m.k) return;                                   // can't start mid-stream
  if (w.decoder.decodeQueueSize > 4 && !m.k) return;              // behind: wait for a keyframe
  w.ready = true;
  const bin = atob(m.d), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  w.ts = (w.ts || 0) + 66666;
  try { w.decoder.decode(new EncodedVideoChunk({ type: m.k ? "key" : "delta", timestamp: w.ts, data: bytes })); VID.stats.got++; }
  catch (e) { console.warn(e); }
}
H.video_data = videoData;
H.video_keyframe = (m) => { const out = VID.out[m.kind]; if (out) out.wantKey = true; };

// ---- the stage: a tile for each camera and screen in your call
function renderStage() {
  const stage = $("stage");
  const streams = streamsHere();
  const mine = Object.keys(VID.out);
  const live = new Set(streams.map((s) => s.key));
  for (const key of [...VID.watching.keys()]) if (!live.has(key)) unwatch(key, true);   // stream ended
  for (const s of streams) if (s.kind === "camera" && !ci(s.user, S.me)) watch(s.user, s.kind);   // cameras: always
  const wanted = [...mine.map((k) => ({ user: S.me, kind: k, key: `${S.me}/${k}`, own: true })), ...streams.filter((s) => !ci(s.user, S.me))];
  if (!wanted.length) { stage.classList.add("hidden"); stage.replaceChildren(); VID.tiles.clear(); return; }
  stage.classList.remove("hidden");
  const keep = new Set(wanted.map((s) => s.key));
  for (const [key, tile] of VID.tiles) if (!keep.has(key)) { tile.remove(); VID.tiles.delete(key); }
  for (const s of wanted) {
    let tile = VID.tiles.get(s.key);
    if (!tile) {
      const label = el("div", { class: "tlabel", text: `${s.kind === "screen" ? "🖥" : "📷"} ${s.own ? "You" : s.user}` });
      const full = el("button", { class: "icon tfull", title: "Full screen", text: "⛶", onclick: () => (tile.querySelector("video,canvas")).requestFullscreen?.() });
      if (s.own) {
        const v = el("video", { muted: true, playsinline: true, autoplay: true, class: s.kind === "camera" ? "mirror" : "" });
        v.muted = true; v.srcObject = VID.out[s.kind].stream; v.play().catch(() => { });
        tile = el("div", { class: "tile live", "data-key": s.key }, v, label, full);
      } else {
        tile = el("div", { class: "tile", "data-key": s.key }, el("canvas", { width: 640, height: 360 }), label, full);
        if (s.kind === "screen") tile.append(el("button", { class: "twatch", text: `Watch ${s.user}'s screen`, onclick: () => watch(s.user, "screen") }));
      }
      VID.tiles.set(s.key, tile);
      stage.append(tile);
    }
    tile.classList.toggle("watching", s.own || VID.watching.has(s.key));
  }
  stage.dataset.count = Math.min(wanted.length, 4);
}

// ------------------------------------------------------------------ profile style: decorations, banners, effects
// Same rules as effects.py in the app, so a card looks the same in both.
const DECORATIONS = [["", "None"], ["flame", "Flames"], ["gold", "Gold ring"], ["neon", "Neon"], ["rainbow", "Rainbow"],
  ["crown", "Crown"], ["halo", "Halo"], ["cat", "Cat ears"], ["hearts", "Hearts"], ["frost", "Frost"], ["leaves", "Leaf wreath"]];
const EFFECTS = [["", "None"], ["snow", "Snow"], ["sparkles", "Sparkles"], ["hearts", "Floating hearts"], ["embers", "Embers"],
  ["confetti", "Confetti"], ["sakura", "Cherry blossoms"], ["bubbles", "Bubbles"], ["stars", "Starry night"]];
const FX_COLORS = {
  snow: ["#ffffff", "#e3f2fd", "#bbdefb"], sparkles: ["#fff59d", "#ffffff", "#ffe082", "#b3e5fc"],
  hearts: ["#ff4f8b", "#ff8fb7", "#ff6f91", "#ffb3cf"], embers: ["#ff6d00", "#ffab40", "#ffd180", "#ff3d00"],
  confetti: ["#ff5252", "#ffd740", "#69f0ae", "#40c4ff", "#e040fb", "#ff6e40"], sakura: ["#f8bbd0", "#f48fb1", "#fce4ec"],
  bubbles: ["#b3e5fc", "#e1f5fe", "#80deea"], stars: ["#ffffff", "#fff9c4", "#e1f5fe"],
};
const FX_COUNT = { snow: 40, sparkles: 22, hearts: 16, embers: 30, confetti: 40, sakura: 18, bubbles: 16, stars: 34 };
const rnd = (a, b) => a + Math.random() * (b - a);
function fxSpawn(fx, w, h, start) {
  const c = FX_COLORS[fx][Math.floor(Math.random() * FX_COLORS[fx].length)];
  const p = { x: rnd(0, w), y: 0, vx: 0, vy: 0, s: 1, rot: rnd(0, 360), vr: 0, age: 0, life: 1e9, c, ph: rnd(0, 6.28) };
  if (fx === "snow") Object.assign(p, { y: start ? rnd(-h, h) : -6, vy: rnd(18, 45), s: rnd(1.2, 3.2) });
  else if (fx === "sparkles") Object.assign(p, { y: rnd(0, h), s: rnd(3, 7), life: rnd(0.8, 1.8), age: start ? rnd(0, 1.5) : 0 });
  else if (fx === "hearts") Object.assign(p, { y: start ? rnd(0, h) : h + 10, vy: -rnd(22, 50), s: rnd(5, 10), vr: rnd(-20, 20) });
  else if (fx === "embers") Object.assign(p, { y: start ? rnd(0, h) : h + 4, vy: -rnd(25, 60), s: rnd(1.2, 3), life: rnd(2.5, 5), age: start ? rnd(0, 2) : 0 });
  else if (fx === "confetti") Object.assign(p, { y: start ? rnd(-h, h) : -8, vy: rnd(40, 80), vx: rnd(-15, 15), s: rnd(3, 6), vr: rnd(-240, 240) });
  else if (fx === "sakura") Object.assign(p, { y: start ? rnd(-h, h) : -8, vy: rnd(20, 40), vx: rnd(10, 30), x: rnd(-w * 0.3, w), s: rnd(4, 7), vr: rnd(-90, 90) });
  else if (fx === "bubbles") Object.assign(p, { y: start ? rnd(0, h) : h + 10, vy: -rnd(15, 35), s: rnd(3, 9) });
  else if (fx === "stars") Object.assign(p, { y: rnd(0, h), s: rnd(0.8, 2.2), life: rnd(2, 5), age: start ? rnd(0, 4) : 0 });
  return p;
}
function fxAlpha(fx, p) {
  if (p.life < 1e8) return Math.max(0, Math.sin(Math.PI * Math.min(1, p.age / p.life)));
  return fx === "hearts" || fx === "bubbles" ? 0.9 : 0.85;
}
function fxDraw(fx, parts, g) {
  for (const p of parts) {
    const a = fxAlpha(fx, p);
    if (a <= 0.01) continue;
    g.save(); g.translate(p.x, p.y);
    if (["confetti", "sakura", "hearts"].includes(fx)) g.rotate(p.rot * Math.PI / 180);
    g.globalAlpha = a; g.fillStyle = p.c; g.strokeStyle = p.c;
    const s = p.s;
    g.beginPath();
    if (fx === "snow" || fx === "stars") { g.arc(0, 0, s, 0, 7); g.fill(); }
    else if (fx === "sparkles") {
      const r = s * (0.6 + 0.4 * a);
      for (let k = 0; k < 8; k++) { const rr = k % 2 ? r * 0.35 : r, an = Math.PI * k / 4 - Math.PI / 2; g[k ? "lineTo" : "moveTo"](Math.cos(an) * rr, Math.sin(an) * rr); }
      g.closePath(); g.fill();
    } else if (fx === "hearts") {
      g.moveTo(0, s * 0.3); g.bezierCurveTo(-s * 0.6, -s * 0.3, -s * 1.1, s * 0.4, 0, s);
      g.bezierCurveTo(s * 1.1, s * 0.4, s * 0.6, -s * 0.3, 0, s * 0.3); g.fill();
    } else if (fx === "embers") {
      const gr = g.createRadialGradient(0, 0, 0, 0, 0, s * 3); gr.addColorStop(0, p.c); gr.addColorStop(1, p.c + "00");
      g.fillStyle = gr; g.arc(0, 0, s * 3, 0, 7); g.fill();
    } else if (fx === "confetti") { g.fillRect(-s / 2, -s, s, s * 2 * Math.abs(Math.cos(p.rot * Math.PI / 90)) + 0.5); }
    else if (fx === "sakura") { g.ellipse(0, 0, s, s * 0.55, 0, 0, 7); g.fill(); }
    else if (fx === "bubbles") {
      g.lineWidth = 1.2; g.arc(0, 0, s, 0, 7); g.stroke();
      g.beginPath(); g.strokeStyle = "rgba(255,255,255,.8)"; g.lineWidth = 1; g.arc(-s * 0.25, -s * 0.25, s * 0.35, Math.PI, Math.PI * 1.5); g.stroke();
    }
    g.restore();
  }
}
function startEffect(canvas, fx) {
  if (!fx || !FX_COUNT[fx] || !look().animations) return;
  const g = canvas.getContext("2d");
  let parts = null, last = performance.now();
  const frame = (now) => {
    if (!canvas.isConnected) return;                              // the card closed
    const w = canvas.width = canvas.clientWidth, h = canvas.height = canvas.clientHeight;
    if (!parts) parts = Array.from({ length: FX_COUNT[fx] }, () => fxSpawn(fx, w, h, true));
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    parts.forEach((p, i) => {
      p.age += dt;
      const sway = Math.sin(p.age * 1.6 + p.ph);
      p.x += (p.vx + (["snow", "embers", "bubbles", "sakura"].includes(fx) ? sway * 12 : 0)) * dt;
      p.y += p.vy * dt; p.rot += p.vr * dt;
      if (p.age > p.life || p.y > h + 12 || p.y < -14 || p.x > w + 14) parts[i] = fxSpawn(fx, w, h, false);
    });
    g.clearRect(0, 0, w, h);
    fxDraw(fx, parts, g);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
function bannerUrl(bn) { return bn ? SERVER.api(`/bn/${bn}`) : ""; }

// ------------------------------------------------------------------ wiring
applyLook();
$("loginform").addEventListener("submit", (e) => {
  e.preventDefault();
  if (SERVER.pick) {
    const host = cleanServer($("server").value);
    if (!host) { loginError("Type the server's address (its DuckDNS name, e.g. campfire-shaman)"); return; }
    SERVER.host = host; store.set("server", host); $("server").value = host;
  }
  S.everConnected = false;
  login($("user").value.trim(), $("pass").value, $("remember").checked);
});
$("input").addEventListener("keydown", (e) => {
  const box = $("mentions");
  if (!box.classList.contains("hidden") && ["ArrowDown", "ArrowUp", "Tab"].includes(e.key)) {
    e.preventDefault();
    const opts = [...box.querySelectorAll(".opt")], i = opts.findIndex((o) => o.classList.contains("on"));
    const j = e.key === "ArrowUp" ? (i - 1 + opts.length) % opts.length : e.key === "Tab" ? i : (i + 1) % opts.length;
    if (e.key === "Tab") { pickMention(opts[Math.max(0, i)].dataset.name); return; }
    opts.forEach((o, k) => o.classList.toggle("on", k === j));
    return;
  }
  if (e.key === "Escape") { if (!box.classList.contains("hidden")) box.classList.add("hidden"); else if (S.replyTo || S.editing) cancelCompose(); return; }
  if (e.key === "ArrowUp" && !$("input").value && editLast()) { e.preventDefault(); return; }
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
});
$("input").addEventListener("input", () => { grow(); maybeTyping(); updateMentions(); });
$("input").addEventListener("blur", () => setTimeout(() => $("mentions").classList.add("hidden"), 150));
$("composebar").querySelector(".x").onclick = cancelCompose;
$("input").addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files || [])];
  if (files.length) { e.preventDefault(); uploadFiles(files); }
});
$("attach").onclick = () => $("file").click();
$("file").onchange = () => { uploadFiles([...$("file").files]); $("file").value = ""; };
$("emojibtn").onclick = () => picker("emoji");
$("gifbtn").onclick = () => picker("gif");
$("openside").onclick = () => document.body.classList.toggle("show-side");
$("openpeople").onclick = () => document.body.classList.toggle("show-people");
$("msgs").addEventListener("click", closeDrawers);
// stay at the newest message while pictures finish loading (they change the height)
let stick = true;
$("msgs").addEventListener("scroll", () => { const b = $("msgs"); stick = b.scrollTop + b.clientHeight >= b.scrollHeight - 40; });
$("msgs").addEventListener("load", () => { if (stick) $("msgs").scrollTop = $("msgs").scrollHeight; }, true);
$("msgs").addEventListener("loadedmetadata", () => { if (stick) $("msgs").scrollTop = $("msgs").scrollHeight; }, true);
let dragDepth = 0;
document.addEventListener("dragenter", (e) => {
  if (!S.connected || ![...(e.dataTransfer?.types || [])].includes("Files")) return;
  if (dragDepth++ === 0) document.body.append(el("div", { id: "drop", text: `Drop to send to ${convName(S.current)}` }));
});
document.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; $("drop")?.remove(); } });
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", (e) => {
  e.preventDefault(); dragDepth = 0; $("drop")?.remove();
  if (S.connected && e.dataTransfer?.files?.length) uploadFiles([...e.dataTransfer.files]);
});
setInterval(() => { if (S.connected) send({ t: "ping" }); }, 30000);

SERVER.init();
if (SERVER.pick) {
  $("serverrow").classList.remove("hidden");
  $("server").value = SERVER.host;
}
const saved = store.get("creds");
if (saved && saved.user) {
  $("user").value = saved.user;
  login(saved.user, saved.pass, true);
}
window.Campfire = S;

// ------------------------------------------------------------------ the Android / iPhone app (Capacitor)
// The same page runs inside the phone apps (mobile/). There, window.Capacitor has the native bits.
function nativeCall(on, chan) {
  const Call = NATIVE && window.Capacitor.Plugins.Call;      // Android only: keeps the mic going in the background
  if (!Call) return;
  (on ? Call.start({ title: `In ${chan && chan.startsWith("g:") ? "a call" : chan || "a call"}`, text: "Tap to go back to Ember" }) : Call.stop())
    .catch((e) => console.warn(e));
}
let nativeNotifId = 1;
function nativeNotify(title, body, key) {
  const LN = window.Capacitor.Plugins.LocalNotifications;
  if (!LN || !look().notify || !document.hidden) return;     // only when the app isn't on screen
  LN.schedule({ notifications: [{ id: nativeNotifId++ % 2000000000, title, body: (body || "").slice(0, 200), extra: { key: key || "" } }] })
    .catch(() => { });
}
if (NATIVE) {
  document.body.classList.add("native", "native-" + window.Capacitor.getPlatform());
  const P = window.Capacitor.Plugins;
  P.StatusBar?.setStyle({ style: "DARK" }).catch(() => { });
  if (window.Capacitor.getPlatform() === "android") P.StatusBar?.setBackgroundColor({ color: "#100c22" }).catch(() => { });
  P.LocalNotifications?.requestPermissions().catch(() => { });
  P.LocalNotifications?.addListener("localNotificationActionPerformed", (a) => {
    const key = a.notification?.extra?.key; if (key && S.me) openConv(key);
  });
  // Android's back button: close whatever is open, then leave the app (it keeps running, like other chat apps)
  P.App?.addListener("backButton", () => {
    const modalBg = $("modalbg") || document.querySelector(".modal")?.parentElement;
    if (document.querySelector(".pop")) closePops();
    else if (modalBg && modalBg.parentElement === document.body) modalBg.remove();
    else if (document.body.classList.contains("show-side") || document.body.classList.contains("show-people")) closeDrawers();
    else if (S.replyTo || S.editing) cancelCompose();
    else P.App.minimizeApp();
  });
  // coming back to the app: reconnect at once if the connection died while it was in the background
  P.App?.addListener("resume", () => { if (S.creds && (!S.ws || S.ws.readyState > 1)) connect(); });
}                // handy for debugging (and the tests)
