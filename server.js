require("dotenv").config();
const express = require("express");
const http = require("http");
const session = require("express-session");
const { Server } = require("socket.io");
const { OAuth2Client } = require("google-auth-library");

const CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const gClient = new OAuth2Client(CLIENT_ID);
const app = express();
app.set("trust proxy", 1); // O Render termina HTTPS no proxy
const server = http.createServer(app);
const io = new Server(server);

const sessionMw = session({
  secret: process.env.SESSION_SECRET || "dev-secret",
  proxy: true,
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production" }
});
app.use(express.json());
app.use(sessionMw);
io.engine.use(sessionMw);

// ---------- Login ----------
app.get("/api/config", (req, res) => res.json({ clientId: CLIENT_ID }));
app.post("/api/login", async (req, res) => {
  try {
    const t = await gClient.verifyIdToken({ idToken: req.body.credential, audience: CLIENT_ID });
    const p = t.getPayload();
    req.session.user = { id: p.sub, nome: p.name, email: p.email, foto: p.picture };
    req.session.save(err => err ? res.status(500).json({ erro: "Não foi possível salvar a sessão" }) : res.json(req.session.user));
  } catch (e) { res.status(401).json({ erro: "Token inválido" }); }
});
app.get("/api/me", (req, res) => req.session.user ? res.json(req.session.user) : res.status(401).json({ erro: "Não logado" }));
app.post("/api/logout", (req, res) => req.session.destroy(() => res.json({ ok: true })));

// ---------- Salas (em memória) ----------
const SEATS = 8;
const rooms = new Map(); // id -> room
let nextId = 1;

function newRoom(owner, nome) {
  const id = String(nextId++);
  const room = {
    id, nome: nome.slice(0, 40), ownerId: owner.id,
    admins: new Set(), banned: new Set(), locked: false,
    seats: Array.from({ length: SEATS }, () => ({ userId: null, locked: false })),
    members: new Map(), // socket.id -> user
    music: null
  };
  rooms.set(id, room);
  return room;
}
const roleOf = (room, uid) => uid === room.ownerId ? "dono" : room.admins.has(uid) ? "adm" : "membro";
const isMod = (room, uid) => roleOf(room, uid) !== "membro";
const userOnline = (room, uid) => [...room.members.values()].find(u => u.id === uid);

function snapshot(room) {
  const users = {};
  for (const u of room.members.values()) users[u.id] = { id: u.id, nome: u.nome, foto: u.foto, role: roleOf(room, u.id) };
  return {
    id: room.id, nome: room.nome, ownerId: room.ownerId, locked: room.locked, music: room.music,
    seats: room.seats.map(s => ({ locked: s.locked, userId: s.userId })),
    users
  };
}
const push = room => io.to("r" + room.id).emit("state", snapshot(room));
const sys = (room, texto) => io.to("r" + room.id).emit("chat", { sistema: true, texto, t: Date.now() });

app.get("/api/rooms", (req, res) => {
  if (!req.session.user) return res.status(401).end();
  res.json([...rooms.values()].map(r => ({
    id: r.id, nome: r.nome, locked: r.locked, online: new Set([...r.members.values()].map(u => u.id)).size,
    dono: (userOnline(r, r.ownerId) || {}).nome || null, ownerId: r.ownerId
  })));
});
app.post("/api/rooms", (req, res) => {
  const u = req.session.user; if (!u) return res.status(401).end();
  const nome = String(req.body.nome || "").trim() || `Sala de ${u.nome}`;
  const r = newRoom(u, nome);
  r.ownerName = u.nome;
  res.json({ id: r.id });
});

function leaveSeat(room, uid) {
  room.seats.forEach(s => { if (s.userId === uid) s.userId = null; });
}
function ytId(url) {
  const m = String(url).match(/(?:youtu\.be\/|v=|embed\/|shorts\/)([\w-]{11})/);
  return m ? m[1] : null;
}

io.on("connection", socket => {
  const user = socket.request.session && socket.request.session.user;
  if (!user) return socket.disconnect(true);
  let room = null;

  const out = (cb, o) => typeof cb === "function" && cb(o);

  socket.on("join", (roomId, cb) => {
    const r = rooms.get(String(roomId));
    if (!r) return out(cb, { erro: "Sala não existe" });
    if (r.banned.has(user.id)) return out(cb, { erro: "Você foi expulso desta sala" });
    if (r.locked && !isMod(r, user.id)) return out(cb, { erro: "Sala trancada 🔒" });
    room = r;
    r.members.set(socket.id, user);
    socket.join("r" + r.id);
    sys(r, `${user.nome} entrou na sala`);
    push(r);
    // lista quem está falando para o novo ouvinte conectar
    const speakers = [...r.members.entries()].filter(([sid, u]) => r.seats.some(s => s.userId === u.id) && sid !== socket.id).map(([sid]) => sid);
    out(cb, { ok: true, eu: user.id, speakers });
  });

  socket.on("chat", texto => {
    if (!room) return;
    texto = String(texto || "").slice(0, 300).trim(); if (!texto) return;
    io.to("r" + room.id).emit("chat", { de: user.nome, foto: user.foto, role: roleOf(room, user.id), texto, t: Date.now() });
  });

  // Mensagens privadas: apenas remetente e destinatário recebem o evento.
  socket.on("private-message", (dados = {}, cb) => {
    if (!room || !room.members.has(socket.id)) return out(cb, { erro: "Entre em uma sala primeiro" });
    const destinatario = String(dados.to || "");
    const texto = String(dados.text || "").slice(0, 500).trim();
    if (!destinatario || destinatario === user.id || !texto) return out(cb, { erro: "Mensagem inválida" });
    const socketsDoDestinatario = [...room.members.entries()].filter(([, u]) => u.id === destinatario);
    if (!socketsDoDestinatario.length) return out(cb, { erro: "Essa pessoa não está mais na sala" });
    const msg = { from: user.id, fromName: user.nome, to: destinatario, text: texto, t: Date.now() };
    socket.emit("private-message", msg);
    for (const [sid] of socketsDoDestinatario) io.to(sid).emit("private-message", msg);
    out(cb, { ok: true });
  });

  // sentar numa cadeirinha
  socket.on("sit", (i, cb) => {
    if (!room || !(i >= 0 && i < SEATS)) return;
    const s = room.seats[i];
    if (s.userId) return out(cb, { erro: "Cadeira ocupada" });
    if (s.locked && !isMod(room, user.id)) return out(cb, { erro: "Cadeira trancada 🔒" });
    leaveSeat(room, user.id);
    s.userId = user.id;
    push(room);
    socket.to("r" + room.id).emit("speaker-up", socket.id);
    out(cb, { ok: true });
  });
  socket.on("stand", () => {
    if (!room) return;
    leaveSeat(room, user.id);
    push(room);
    socket.to("r" + room.id).emit("speaker-down", socket.id);
  });

  // moderação
  const target = uid => [...room.members.entries()].filter(([, u]) => u.id === uid);
  socket.on("mod", (acao, dados = {}, cb) => {
    if (!room) return;
    const me = user.id, meuRole = roleOf(room, me);
    const alvoRole = dados.userId ? roleOf(room, dados.userId) : null;
    const ehDono = meuRole === "dono", ehMod = meuRole !== "membro";
    if (!ehMod) return out(cb, { erro: "Sem permissão" });

    switch (acao) {
      case "darAdm":
        if (!ehDono) return out(cb, { erro: "Só o dono dá ADM" });
        room.admins.add(dados.userId); sys(room, `${(userOnline(room, dados.userId) || {}).nome || "Usuário"} agora é ADM 🛡️`); break;
      case "tirarAdm":
        if (!ehDono) return out(cb, { erro: "Só o dono tira ADM" });
        room.admins.delete(dados.userId); break;
      case "expulsar": {
        if (alvoRole === "dono" || (alvoRole === "adm" && !ehDono)) return out(cb, { erro: "Você não pode expulsar essa pessoa" });
        room.banned.add(dados.userId);
        leaveSeat(room, dados.userId);
        for (const [sid, u] of target(dados.userId)) {
          io.to(sid).emit("expulso");
          const sk = io.sockets.sockets.get(sid);
          if (sk) { sk.leave("r" + room.id); }
          room.members.delete(sid);
          io.to("r" + room.id).emit("speaker-down", sid);
          sys(room, `${u.nome} foi expulso`);
        }
        break;
      }
      case "tirarDaCadeira":
        if (alvoRole === "dono" && !ehDono) return out(cb, { erro: "Sem permissão" });
        leaveSeat(room, dados.userId);
        for (const [sid] of target(dados.userId)) io.to("r" + room.id).emit("speaker-down", sid);
        break;
      case "trancarCadeira": {
        const s = room.seats[dados.seat]; if (!s) return;
        s.locked = !s.locked;
        if (s.locked && s.userId && roleOf(room, s.userId) === "membro") {
          const uid = s.userId; s.userId = null;
          for (const [sid] of target(uid)) io.to("r" + room.id).emit("speaker-down", sid);
        }
        break;
      }
      case "trancarSala":
        room.locked = !room.locked; sys(room, room.locked ? "Sala trancada 🔒" : "Sala aberta 🔓"); break;
      case "musica": {
        if (!dados.url) room.music = null;
        else {
          const id = ytId(dados.url); if (!id) return out(cb, { erro: "Link do YouTube inválido" });
          room.music = { videoId: id, por: user.nome, t: Date.now() };
          sys(room, `${user.nome} colocou uma música 🎵`);
        }
        break;
      }
      case "excluirSala":
        if (!ehDono) return out(cb, { erro: "Só o dono" });
        io.to("r" + room.id).emit("expulso"); rooms.delete(room.id); return out(cb, { ok: true });
      default: return;
    }
    push(room); out(cb, { ok: true });
  });

  // sinalização WebRTC (voz)
  socket.on("signal", ({ to, kind, data, toSpeaker }) => {
    if (!room || !room.members.has(to)) return;
    io.to(to).emit("signal", { from: socket.id, kind, data, toSpeaker });
  });

  socket.on("disconnect", () => {
    if (!room) return;
    room.members.delete(socket.id);
    if (!userOnline(room, user.id)) leaveSeat(room, user.id);
    socket.to("r" + room.id).emit("speaker-down", socket.id);
    push(room);
  });
});

const path = require("path");
app.get("/privacidade",(q,r)=>r.sendFile(path.join(__dirname,"privacidade.html")));
app.get("/termos",(q,r)=>r.sendFile(path.join(__dirname,"termos.html")));
["index.html","app.js","style.css","voice-effects.js"].forEach(f => app.get(f==="index.html" ? ["/","/index.html"] : "/"+f, (req,res)=>res.sendFile(path.join(__dirname,f))));
server.listen(process.env.PORT || 3000, () => console.log("Veepa rodando em http://localhost:" + (process.env.PORT || 3000)));
