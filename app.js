const $ = id => document.getElementById(id);
let eu = null, socket = null, estado = null, salaId = null;
let stream = null, rawMicStream = null, audioContext = null, voiceNode = null, micLigado = true;
let efeitoVoz = "none";
let dmAtivo = null;
const conversasPrivadas = {};
let privadosNaoLidos = 0;
const naoLidos = {};
let usuariosOnline = {};
const nomesEfeito = {none:"Normal",baby:"Bebê",woman:"Mulher",galan:"Homem galã",game:"Videogame"};
const pcsOut = {}; // ouvinte sid -> pc (eu falando)
const pcsIn = {};  // falante sid  -> pc (eu ouvindo)
// Sinalização Socket.IO pode entregar ICE antes de a oferta/resposta criar o PC.
const icePendente = { out: {}, in: {} };
let iceCache = null, iceValidade = 0;
async function configVoz(){
  if (iceCache && Date.now() < iceValidade) return iceCache;
  try {
    const r = await fetch("/api/ice", {cache:"no-store"});
    if(!r.ok) throw new Error("TURN indisponível");
    const data = await r.json();
    if(!Array.isArray(data.iceServers) || !data.iceServers.length) throw new Error("Configuração vazia");
    iceCache = data; iceValidade = Date.now() + 45 * 60 * 1000; return data;
  } catch(e){
    console.warn("Sem servidor de retransmissão de voz", e);
    return {iceServers:[{urls:["stun:stun.l.google.com:19302","stun:stun.cloudflare.com:3478"]}]};
  }
}

function tela(n){ ["telaLogin","telaLobby","telaSala"].forEach(t=>$(t).classList.toggle("hidden",t!==n)); }
const esc = s => String(s).replace(/[&<>"']/g, c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));

/* ---------- Login ---------- */
async function aoLogar(resp){
  try {
    const r = await fetch("/api/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({credential:resp.credential})});
    if(!r.ok) throw new Error("Falha no login. Tente novamente.");
    const me = await fetch("/api/me", {cache:"no-store"});
    if(!me.ok) throw new Error("Não foi possível manter sua sessão. Verifique se os cookies estão permitidos e tente novamente.");
    eu = await me.json(); await lobby();
  } catch(e) { alert(e.message || "Falha no login. Tente novamente."); }
}
async function sair(){ await fetch("/api/logout",{method:"POST"}); location.reload(); }
(async()=>{
  const me = await fetch("/api/me"); if(me.ok){ eu = await me.json(); return lobby(); }
  tela("telaLogin");
  const {clientId} = await (await fetch("/api/config")).json();
  const iniciar=()=>{ google.accounts.id.initialize({client_id:clientId,callback:aoLogar});
    google.accounts.id.renderButton($("gbtn"),{theme:"filled_blue",size:"large",text:"signin_with"}); };
  window.google ? iniciar() : window.addEventListener("load",iniciar);
})();

/* ---------- Lobby ---------- */
async function lobby(){
  tela("telaLobby");
  $("meuFoto").src = eu.foto; $("meuNome").textContent = eu.nome;
  if(!socket) conectarPresenca();
  const r = await fetch("/api/rooms", {cache:"no-store"});
  if (!r.ok) { alert("Sua sessão expirou. Entre novamente."); location.reload(); return; }
  const salas = await r.json();
  $("listaSalas").innerHTML = salas.length ? salas.map(s=>`
    <div class="sala-item"><div><b>${esc(s.nome)}</b> ${s.locked?"🔒":""}<br><small>${s.online} online</small></div>
    <button onclick="entrar('${s.id}')">Entrar</button></div>`).join("") : "<p>Nenhuma sala ainda. Crie a sua! 🦇</p>";
}
function conectarPresenca(){
  socket = io();
  socket.on("connect_error", ()=>{});
  socket.on("online-users", lista=>{
    usuariosOnline = Object.fromEntries((lista||[]).map(u=>[u.id,u]));
    desenharPessoas();
  });
  socket.on("private-message", m=>{
    const otherId = m.from === eu.id ? m.to : m.from;
    if(!conversasPrivadas[otherId]) conversasPrivadas[otherId] = [];
    conversasPrivadas[otherId].push(m);
    if(m.from !== eu.id && dmAtivo !== otherId) { naoLidos[otherId]=(naoLidos[otherId]||0)+1; privadosNaoLidos++; }
    atualizarBotaoPrivado();
    atualizarBadgePrivados();
    if(dmAtivo === otherId) {
      const draft = $("dmText")?.value || "";
      desenharPrivado();
      if($("dmText")) { $("dmText").value = draft; $("dmText").focus(); }
    }
  });
}
function desenharPessoas(){
  const cont=$("listaPessoas"); if(!cont) return;
  const lista=Object.values(usuariosOnline).filter(u=>u.id!==eu?.id).sort((a,b)=>a.nome.localeCompare(b.nome,"pt-BR"));
  cont.innerHTML = lista.length ? lista.map(u=>{
    const inRoom=!!u.roomId;
    const n=naoLidos[u.id]||0;
    return `<article class="pessoa-item">
      <button class="avatar-com-selo" onclick="clicarFotoPessoa('${u.id}')" aria-label="${inRoom?"Entrar na sala de":"Ver perfil de"} ${esc(u.nome)}">
        <img src="${esc(u.foto||"")}" alt="">${inRoom?'<span class="presenca na-sala"><i></i><i></i><i></i></span>':""}
      </button>
      <div class="pessoa-info"><b>${esc(u.nome)}</b><small>${inRoom?`Está na sala: ${esc(u.roomName)}`:"Online"}</small></div>
      <button class="btn-privado" onclick="abrirPrivado('${u.id}')">Bate-papo${n?` · ${n}`:""}</button>
    </article>`;
  }).join("") : `<p class="vazio">Ninguém mais está online agora.</p>`;
}
function clicarFotoPessoa(uid){
  const u=usuariosOnline[uid]; if(!u) return;
  if(u.roomId) entrar(u.roomId);
  else abrirPerfilBasico(u);
}
function abrirPerfilBasico(u){
  modal(`<div class="perfil-basico"><img src="${esc(u.foto||"")}" alt=""><h4>${esc(u.nome)}</h4><p>Online</p><button onclick="abrirPrivado('${u.id}')">✉️ Mandar mensagem privada</button></div>`);
}
function atualizarBadgePrivados(){ if(!socket || !socket.connected) return; desenharPessoas(); }

async function criarSala(){
  const botao = document.querySelector(".criar button");
  botao.disabled = true;
  try {
    const r = await fetch("/api/rooms",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({nome:$("nomeSala").value})});
    if(r.status === 401) { alert("Sua sessão expirou. Entre novamente."); location.reload(); return; }
    if(!r.ok) throw new Error("Não foi possível criar a sala. Tente novamente.");
    const {id} = await r.json(); entrar(id);
  } catch(e) { alert(e.message || "Não foi possível criar a sala. Tente novamente."); }
  finally { botao.disabled = false; }
}

/* ---------- Sala ---------- */
function entrar(id){
  if(!socket) conectarPresenca();
  socket.on("connect_error", () => { if(socket) socket.disconnect(); socket=null; alert("Não foi possível conectar à sala. Tente novamente."); lobby(); });
  const pedirEntrada = ()=> socket.timeout(10000).emit("join", id, (err,res)=>{
    if(err || !res) { alert("A sala não respondeu. Tente novamente."); socket.disconnect(); socket=null; return lobby(); }
    if(res.erro){ alert(res.erro); socket.disconnect(); socket=null; return lobby(); }
    salaId = id; tela("telaSala"); $("chat").innerHTML = "";
    res.speakers.forEach(conectarAoFalante);
  });
  socket.on("state", s=>{ estado = s; desenhar(); });
  socket.on("chat", m=>{
    const d = document.createElement("div");
    d.className = "m" + (m.sistema?" s":"");
    d.innerHTML = m.sistema ? esc(m.texto) :
      `${m.role!=="membro"?`<span class="tag">${m.role==="dono"?"DONO":"ADM"}</span>`:""}<b>${esc(m.de)}:</b> ${esc(m.texto)}`;
    $("chat").appendChild(d); $("chat").scrollTop = 1e9;
  });

  socket.on("expulso", ()=>{ alert("Você saiu/foi removido da sala."); sairSala(); });
  socket.on("speaker-up", conectarAoFalante);
  socket.on("speaker-down", sid=>{ fecharIn(sid); fecharOut(sid); });
  socket.on("signal", tratarSinal);
  if(socket.connected) pedirEntrada();
  socket.on("connect", pedirEntrada);
}
function sairSala(){
  levantar(true);
  Object.keys(pcsIn).forEach(fecharIn); Object.keys(pcsOut).forEach(fecharOut);
  if(socket) socket.disconnect(); socket = null; estado = null; dmAtivo = null;
  $("player").innerHTML = ""; lobby();
}
const souMod = () => estado && (estado.ownerId===eu.id || (estado.users[eu.id]||{}).role==="adm");
const souDono = () => estado && estado.ownerId===eu.id;
const minhaCadeira = () => estado.seats.findIndex(s=>s.userId===eu.id);

function desenhar(){
  const s = estado;
  $("salaNome").textContent = s.nome; $("salaLock").textContent = s.locked ? "🔒" : "";
  $("seats").innerHTML = s.seats.map((c,i)=>{
    const u = c.userId && s.users[c.userId];
    const conteudo = u ? `<img src="${esc(u.foto)}">` : c.locked ? "🔒" : "+";
    const nome = u ? `${u.role==="dono"?'<span class="tag">🏠</span>':u.role==="adm"?'<span class="tag">ADM</span>':""}${esc(u.nome)}` : `Nº.${i+1}`;
    return `<div class="seat ${c.locked?"trancada":""}" id="seat${i}" onclick="clicouCadeira(${i})"><div class="circ">${conteudo}</div><div class="nome">${nome}</div></div>`;
  }).join("");
  const sentado = minhaCadeira() >= 0;
  $("btnMic").classList.toggle("hidden", !sentado); $("btnEfeito").classList.toggle("hidden", !sentado); $("btnLevantar").classList.toggle("hidden", !sentado);
  $("btnMenu").classList.toggle("hidden", !souMod());
  const p = $("player");
  if(s.music){
    if(p.dataset.v !== s.music.videoId + s.music.t){
      p.dataset.v = s.music.videoId + s.music.t;
      p.innerHTML = `<iframe allow="autoplay; encrypted-media" src="https://www.youtube.com/embed/${s.music.videoId}?autoplay=1&playsinline=1"></iframe><small>🎵 por ${esc(s.music.por)}</small>`;
    }
    p.classList.remove("hidden");
  } else { p.innerHTML = ""; p.dataset.v = ""; p.classList.add("hidden"); }
  // se fui tirado da cadeira, solta o mic
  if(!sentado && stream) pararMic();
}

function clicouCadeira(i){
  const c = estado.seats[i], u = c.userId && estado.users[c.userId];
  if(u){
    if(u.id === eu.id) return modal(`<h4>${esc(u.nome)} (você)</h4><button onclick="levantar();fecharModal()">Sair da cadeira</button>`);
    return menuUsuario(u);
  }
  if(c.locked && !souMod()) return alert("Cadeira trancada 🔒");
  let extra = souMod() ? `<button onclick="mod('trancarCadeira',{seat:${i}});fecharModal()">${c.locked?"🔓 Destrancar":"🔒 Trancar"} cadeira</button>` : "";
  if(c.locked && !souMod()) return;
  modal(`<h4>Cadeira Nº.${i+1}</h4><button onclick="sentar(${i});fecharModal()">🪑 Sentar aqui</button>${extra}`);
}
function menuUsuario(u){
  let b = `<button onclick="abrirPrivado('${u.id}')">✉️ Mensagem privada</button>`;
  if(souMod() && u.role!=="dono"){
    b += `<button onclick="mod('tirarDaCadeira',{userId:'${u.id}'});fecharModal()">Tirar da cadeira</button>`;
    if(souDono() || u.role==="membro") b += `<button class="perigo" onclick="mod('expulsar',{userId:'${u.id}'});fecharModal()">🚪 Expulsar da sala</button>`;
  }
  if(souDono() && u.role!=="dono") b += u.role==="adm"
    ? `<button onclick="mod('tirarAdm',{userId:'${u.id}'});fecharModal()">Tirar ADM</button>`
    : `<button onclick="mod('darAdm',{userId:'${u.id}'});fecharModal()">🛡️ Dar ADM</button>`;
  modal(`<h4>${esc(u.nome)} · ${u.role}</h4>${b||"<p>Sem ações disponíveis.</p>"}`);
}
function abrirMenuSala(){
  modal(`<h4>Menu da sala</h4>
    <button onclick="mod('trancarSala');fecharModal()">${estado.locked?"🔓 Abrir":"🔒 Trancar"} sala</button>
    <button onclick="listaMembros()">👥 Pessoas na sala (dar ADM / expulsar)</button>
    ${souDono()?`<button class="perigo" onclick="if(confirm('Excluir a sala?'))mod('excluirSala');fecharModal()">🗑️ Excluir sala</button>`:""}`);
}
function listaMembros(){
  const us = Object.values(estado.users);
  const conversas = Object.keys(conversasPrivadas).filter(id=>id!==eu.id);
  modal(`<h4>Pessoas na sala</h4><p>Escolha alguém para abrir o menu e mandar uma mensagem privada.</p>` +
    us.filter(u=>u.id!==eu.id).map(u=>`<button onclick="menuUsuario(estado.users['${u.id}'])">${esc(u.nome)} · ${u.role}${conversasPrivadas[u.id]?.length?" · ✉️":""}</button>`).join("") +
    (conversas.length ? `<h4>Conversas desta sessão</h4>`+conversas.map(id=>`<button onclick="abrirPrivado('${id}')">✉️ ${esc(usuariosOnline[id]?.nome || estado.users[id]?.nome || "Pessoa")}</button>`).join("") : ""));
}
function atualizarBotaoPrivado(){
  const b=$("btnPessoas"); if(b) b.textContent = privadosNaoLidos ? `👥 ${privadosNaoLidos}` : "👥";
}
function abrirPrivado(uid){
  const u=usuariosOnline[uid] || estado?.users?.[uid];
  if(!u) return alert("Essa pessoa não está online agora.");
  dmAtivo=uid; delete naoLidos[uid]; privadosNaoLidos=Object.values(naoLidos).reduce((a,n)=>a+n,0); atualizarBotaoPrivado(); atualizarBadgePrivados();
  if(!conversasPrivadas[uid]) conversasPrivadas[uid]=[];
  desenharPrivado();
}
function desenharPrivado(){
  const u=usuariosOnline[dmAtivo] || estado?.users?.[dmAtivo]; if(!u) return;
  const rows=(conversasPrivadas[dmAtivo]||[]).map(m=>
    `<div class="m"><b>${m.from===eu.id?"Você":esc(m.fromName)}:</b> ${esc(m.text)}</div>`).join("");
  modal(`<h4>🔒 Privado com ${esc(u.nome)}</h4>
    <p class="nota-privado">Essas mensagens aparecem só para vocês dois, não no chat da sala. O histórico é temporário e some ao atualizar a página. Não há criptografia de ponta a ponta.</p>
    <div class="chat chat-privado" id="dmMessages">${rows||"<small>Comece a conversa.</small>"}</div>
    <form class="enviar" onsubmit="enviarPrivado(event)"><input id="dmText" maxlength="500" placeholder="Mensagem privada…" autocomplete="off"><button>Enviar</button></form>
    <button onclick="dmAtivo=null;${estado ? "listaMembros()" : "fecharModal()"}">← Voltar</button>`);
  const el=$("dmMessages"); if(el) el.scrollTop=el.scrollHeight;
  const inp=$("dmText"); if(inp) inp.focus();
}
function enviarPrivado(e){
  e.preventDefault(); const input=$("dmText"), text=input?.value.trim();
  if(!text || !dmAtivo || !socket) return;
  socket.timeout(10000).emit("private-message",{to:dmAtivo,text},(err,res)=>{
    if(err || res?.erro) { if($("dmText") && !$("dmText").value) $("dmText").value=text; alert(res?.erro || "A mensagem não foi enviada. Tente novamente."); }
  });
  input.value="";
}
function abrirMusica(){
  modal(`<h4>🎵 Música da sala</h4>${souMod()?`<input id="urlMusica" placeholder="Cole o link do YouTube">
    <button onclick="mod('musica',{url:$('urlMusica').value});fecharModal()">▶️ Tocar para todos</button>
    <button onclick="mod('musica',{});fecharModal()">⏹️ Parar</button>`:"<p>Só o dono e os ADMs colocam música.</p>"}`);
}
function modal(html){ $("modalBox").innerHTML = html; $("modal").classList.remove("hidden"); }
function fecharModal(){ $("modal").classList.add("hidden"); if($("dmMessages")) dmAtivo=null; }
function mod(acao, dados){ socket.emit("mod", acao, dados||{}, r=>{ if(r && r.erro) alert(r.erro); }); }
function enviar(e){ e.preventDefault(); const v=$("msg").value; if(v.trim()) socket.emit("chat", v); $("msg").value=""; }

/* ---------- Voz (WebRTC) ---------- */
async function prepararVoz(raw){
  rawMicStream = raw;
  try {
    audioContext = new (window.AudioContext || window.webkitAudioContext)();
    await Promise.race([
      audioContext.resume(),
      new Promise((_, reject) => setTimeout(() => reject(new Error("Áudio do navegador suspenso")), 1500))
    ]);
    await audioContext.audioWorklet.addModule("/voice-effects.js");
    const source = audioContext.createMediaStreamSource(raw);
    voiceNode = new AudioWorkletNode(audioContext, "veepa-voice-effect", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    voiceNode.port.postMessage({effect: efeitoVoz});
    const dest = audioContext.createMediaStreamDestination();
    source.connect(voiceNode).connect(dest);
    return dest.stream;
  } catch (e) {
    console.warn("Efeito de voz indisponível neste navegador", e);
    if(audioContext) audioContext.close().catch(()=>{});
    audioContext = null; voiceNode = null;
    return raw;
  }
}
async function sentar(i){
  try{ rawMicStream = await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}}); stream = await prepararVoz(rawMicStream); }
  catch(e){ return alert("Preciso da permissão do microfone para sentar na cadeira 🎤"); }
  micLigado = true; $("btnMic").textContent = "🎤 Mic ligado";
  socket.emit("sit", i, r=>{ if(r.erro){ alert(r.erro); pararMic(); } });
}
function levantar(silencioso){ if(socket && estado && minhaCadeira()>=0) socket.emit("stand"); pararMic(); }
function pararMic(){
  if(stream){ stream.getTracks().forEach(t=>t.stop()); stream = null; }
  if(rawMicStream){ rawMicStream.getTracks().forEach(t=>t.stop()); rawMicStream = null; }
  if(audioContext){ audioContext.close().catch(()=>{}); audioContext = null; voiceNode = null; }
  Object.keys(pcsOut).forEach(fecharOut);
}
function aplicarEfeito(nome){
  efeitoVoz = nome;
  if(voiceNode) voiceNode.port.postMessage({effect:nome});
  $("btnEfeito").textContent = `🎭 Voz: ${nomesEfeito[nome] || "Normal"}`;
  fecharModal();
}
function abrirEfeitos(){
  if(!voiceNode) return alert("Os efeitos de voz não estão disponíveis neste navegador. Tente usar o Chrome ou Safari atualizado.");
  modal(`<h4>🎭 Escolha seu efeito de voz</h4>
    <button onclick="aplicarEfeito('none')">🎙️ Normal</button>
    <button onclick="aplicarEfeito('baby')">👶 Bebê</button>
    <button onclick="aplicarEfeito('woman')">👩 Mulher</button>
    <button onclick="aplicarEfeito('galan')">😎 Homem galã</button>
    <button onclick="aplicarEfeito('game')">🎮 Videogame</button>`);
}
function alternarMic(){
  if(!stream) return; micLigado = !micLigado;
  stream.getAudioTracks().forEach(t=>t.enabled = micLigado);
  $("btnMic").textContent = micLigado ? "🎤 Mic ligado" : "🔇 Mic desligado";
}
function aplicarIcePendente(pc, lado, sid){
  const fila = icePendente[lado][sid] || [];
  delete icePendente[lado][sid];
  fila.forEach(c => pc.addIceCandidate(c).catch(e => console.warn("ICE pendente recusado", e)));
}
function guardarIce(lado, sid, candidate){
  (icePendente[lado][sid] ||= []).push(candidate);
}
function fecharIn(sid){
  if(pcsIn[sid]){ pcsIn[sid].close(); delete pcsIn[sid]; const a=$("a_"+sid); if(a) a.remove(); }
  delete icePendente.in[sid];
}
function fecharOut(sid){
  if(pcsOut[sid]){ pcsOut[sid].close(); delete pcsOut[sid]; }
  delete icePendente.out[sid];
}

// O ouvinte inicia a negociação; o falante responde com o áudio.
async function conectarAoFalante(sid){
  if(!socket || sid === socket.id || pcsIn[sid]) return;
  try {
    const config = await configVoz();
    if(!socket || pcsIn[sid]) return;
    const pc = new RTCPeerConnection(config); pcsIn[sid] = pc;
    pc.addTransceiver("audio",{direction:"recvonly"});
    pc.onicecandidate = e => e.candidate && socket.emit("signal",{to:sid,kind:"ice",data:e.candidate,toSpeaker:true});
    pc.ontrack = e => {
      let a = $("a_"+sid); if(!a){ a = document.createElement("audio"); a.id="a_"+sid; a.autoplay = true; a.playsInline = true; $("audios").appendChild(a); }
      a.srcObject = e.streams[0] || new MediaStream([e.track]);
      a.muted = false; a.volume = 1;
      a.play().catch(err => {
        console.warn("O navegador bloqueou a reprodução", err);
        const liberar = $("btnLiberarAudio"); if(liberar) liberar.classList.remove("hidden");
      });
    };
    pc.onconnectionstatechange = () => console.info("Veepa áudio", sid, pc.connectionState, pc.iceConnectionState);
    const offer = await pc.createOffer(); await pc.setLocalDescription(offer);
    socket.emit("signal",{to:sid,kind:"offer",data:pc.localDescription});
  } catch(e) { console.error("Falha ao iniciar áudio", e); fecharIn(sid); }
}
async function tratarSinal({from,kind,data,toSpeaker}){
  if(kind==="offer"){
    if(!stream || !socket) return;
    try {
      const candidatosAntecipados = icePendente.out[from] || [];
      fecharOut(from);
      icePendente.out[from] = candidatosAntecipados;
      const config = await configVoz();
      if(!socket || !stream) return;
      const pc = new RTCPeerConnection(config); pcsOut[from] = pc;
      stream.getAudioTracks().forEach(t=>pc.addTrack(t,stream));
      pc.onicecandidate = e => e.candidate && socket.emit("signal",{to:from,kind:"ice",data:e.candidate,toSpeaker:false});
      pc.onconnectionstatechange = () => console.info("Veepa envio de áudio", from, pc.connectionState, pc.iceConnectionState);
      await pc.setRemoteDescription(data);
      aplicarIcePendente(pc,"out",from);
      const ans = await pc.createAnswer(); await pc.setLocalDescription(ans);
      socket.emit("signal",{to:from,kind:"answer",data:pc.localDescription});
    } catch(e) { console.error("Falha ao responder áudio", e); fecharOut(from); }
  } else if(kind==="answer"){
    const pc = pcsIn[from];
    if(pc) try { await pc.setRemoteDescription(data); aplicarIcePendente(pc,"in",from); }
    catch(e) { console.error("Falha ao aceitar áudio", e); }
  } else if(kind==="ice"){
    const lado = toSpeaker ? "out" : "in";
    const pc = toSpeaker ? pcsOut[from] : pcsIn[from];
    if(pc && pc.remoteDescription){
      try { await pc.addIceCandidate(data); } catch(e) { console.warn("Candidato ICE ignorado", e); }
    } else guardarIce(lado,from,data);
  }
}

// Toque longo no microfone abre os efeitos; toque curto liga/desliga o mic.
(()=>{ const b=$("btnMic"); let timer=null, long=false;
  b.addEventListener("contextmenu",e=>e.preventDefault());
  b.addEventListener("pointerdown",()=>{ long=false; timer=setTimeout(()=>{ long=true; abrirEfeitos(); },550); });
  ["pointerup","pointercancel","pointerleave"].forEach(ev=>b.addEventListener(ev,()=>clearTimeout(timer)));
  b.addEventListener("click",e=>{ if(long){e.stopImmediatePropagation(); long=false;} },true);
})();

// Compartilha o endereço público do aplicativo, não uma sala específica.
async function compartilharApp(){
  const url = "https://veepa.onrender.com/";
  const dados = {title:"Veepa", text:"Vem conversar comigo no Veepa!", url};
  try {
    if (navigator.share) { await navigator.share(dados); return; }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(url);
      alert("Link do Veepa copiado! Agora é só colar e enviar.");
      return;
    }
  } catch(e) { if (e.name === "AbortError") return; }
  window.prompt("Copie o link do Veepa:", url);
}

function liberarAudio(){
  document.querySelectorAll("#audios audio").forEach(a => a.play().catch(e => console.warn("Não foi possível reproduzir", e)));
  if(audioContext && audioContext.state !== "running") audioContext.resume().catch(()=>{});
  const btn=$("btnLiberarAudio"); if(btn) btn.classList.add("hidden");
}
