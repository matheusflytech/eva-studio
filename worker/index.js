// Eva Studio — worker de WhatsApp via QR code (Baileys).
// Processo separado e sempre ligado (Railway), porque o Baileys mantém um
// socket aberto com o WhatsApp — isso não roda em função serverless da Vercel.
// Este worker só fala com o mesmo Postgres do app principal, não expõe API
// própria além de um health check. Cada sessão é de um canal do contrato
// (eva_studio_canais_whatsapp_qr) ou, antes do SQL de canais, de um agente
// (eva_studio_whatsapp_connections) — ver fonte.js. "chave" = id da sessão.

import http from "node:http";
import pg from "pg";
import QRCode from "qrcode";
import pino from "pino";
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  downloadMediaMessage,
} from "@whiskeysockets/baileys";
import { loadAuthState } from "./auth-store.js";
import {
  agenteDaSessao,
  agentesEmReconexao,
  detectarModo,
  COLUNAS_DE_PAREAMENTO,
  gravarEstado,
  limparSessao,
  numeroDoPareamento,
  temColunasDePareamento,
  sessaoDoAgente,
  sessoesConectadas,
  sessoesPendentes,
} from "./fonte.js";
import { MINUTOS_TRAVADO, expirarTravados, marcarEnviado, marcarFalha, reivindicarItens, somarNoDisparo } from "./fila.js";
import { RITMO, agentesComDisparo, falharPendentesDoChip, paraJid, pausaMs, reivindicarDoDisparo, soltosHoje } from "./ritmo.js";
import { decidirReconexao } from "./desconexao.js";
import { cacheSimples, criarMemoriaDeEnviadas, mensagemParaReenvio } from "./retentativa.js";
import { conteudoDeVoz } from "./voz.js";
import { analisarMensagem, semMencaoAoAgente, usuarioDoJid } from "./contato.js";
import { comCitacao, desembrulhar, textoDaMensagem, trechoCitado } from "./tipos.js";
import { anotarIdDaResposta, aplicarRecibo, statusDoRecibo } from "./entrega.js";
import { chamarMotor, reivindicarEspera } from "./motor.js";
import { gruposParaLinhas, modoDoGrupo, sincronizarGrupos, temTabelaDeGrupos } from "./grupos.js";
import { canPost, createReceiptBuffer, forwardedContext, hasGroupCampaigns, saveChannelProfile } from "./group-campaigns.js";

// Spike Marketing M1: ver como o Baileys entrega o clique em anúncio (Click to
// WhatsApp) antes de gravar origem por aqui. Só loga; não grava nada.
function logarAnuncio(m) {
  if (!m) return;
  for (const corpo of Object.values(m)) {
    const ctx = corpo && typeof corpo === "object" ? corpo.contextInfo : null;
    if (ctx && (ctx.externalAdReply || ctx.conversionSource)) {
      console.log("[spike-anuncio]", JSON.stringify({ externalAdReply: ctx.externalAdReply, conversionSource: ctx.conversionSource, conversionData: ctx.conversionData ? "presente" : null, entryPointConversionSource: ctx.entryPointConversionSource, entryPointConversionApp: ctx.entryPointConversionApp }));
      return;
    }
  }
}

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error("DATABASE_URL não definida. Encerrando.");
  process.exit(1);
}

const EVA_STUDIO_URL = process.env.EVA_STUDIO_URL;
const INTERNAL_API_SECRET = process.env.INTERNAL_API_SECRET;
if (!EVA_STUDIO_URL || !INTERNAL_API_SECRET) {
  console.error("EVA_STUDIO_URL e/ou INTERNAL_API_SECRET não definidas. Encerrando.");
  process.exit(1);
}

// Valida o certificado TLS do Postgres por padrão (evita MITM). Se o provedor
// usar cert self-signed e não der pra fornecer a CA, dá pra desligar
// explicitamente com DATABASE_SSL_REJECT_UNAUTHORIZED=false — decisão
// consciente, não o default silencioso de antes.
const rejectUnauthorized = process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== "false";
// Teto de conexões. Sem isto o node-postgres abre até 10, e este processo
// sozinho comia 10 das 15 vagas do pooler em modo sessão — sobrava quase nada
// pro app. O worker faz polling curto e sequencial; duas conexões bastam.
const pool = new pg.Pool({
  connectionString: DATABASE_URL,
  max: Number(process.env.DATABASE_POOL_MAX || 2),
  idleTimeoutMillis: 10_000,
  ssl: { rejectUnauthorized, ca: process.env.DATABASE_SSL_CA || undefined },
});
const logger = pino({ level: process.env.LOG_LEVEL || "warn" });

const sessions = new Map(); // chave da sessão (canalId ou agentId) -> { sock }
const abertas = new Set(); // chaves com a conexão aberta de verdade ("open")
// "canal" ou "agente": decidido na subida pela existência da tabela nova.
let MODO = "agente";
// Tabela de grupos (SQL 2026-11-07) existe? Decidido na subida, como o MODO.
let TEM_GRUPOS = false;
// Campanhas de grupos (SQL 2026-12-22): etiqueta, recibos por participante e perfil do chip.
let HAS_GROUP_CAMPAIGNS = false;
const groupReceipts = createReceiptBuffer(pool);
// Colunas novas da sessão (pareamento, histórico de quedas): só no modo canal e com o SQL rodado.
let TEM_PAREAMENTO = false;

// Anexo que o cliente mandou. O WhatsApp entrega cada tipo numa chave
// diferente da mensagem; aqui vira um formato só.
const LIMITE_DE_MIDIA = 16 * 1024 * 1024;
const ROTULO_DE_MIDIA = { image: "Foto", audio: "Áudio", video: "Vídeo", document: "Documento", sticker: "Figurinha" };

function extractMedia(msg) {
  const m = msg.message;
  if (!m) return null;
  if (m.imageMessage) return { tipo: "image", info: m.imageMessage };
  if (m.audioMessage) return { tipo: "audio", info: m.audioMessage };
  if (m.videoMessage) return { tipo: "video", info: m.videoMessage };
  if (m.documentMessage) return { tipo: "document", info: m.documentMessage };
  if (m.stickerMessage) return { tipo: "sticker", info: m.stickerMessage };
  return null;
}

// Baixa o arquivo do WhatsApp e manda direto pro storage do app. O worker não
// tem a chave do storage de propósito: pede uma URL de envio ao app.
async function guardarMidia(agentId, sock, msg, midia) {
  try {
    const tamanho = Number(midia.info.fileLength ?? 0);
    if (tamanho > LIMITE_DE_MIDIA) return null;

    const buffer = await downloadMediaMessage(msg, "buffer", {}, {
      logger,
      reuploadRequest: sock.updateMediaMessage,
    });
    if (!buffer || buffer.length === 0 || buffer.length > LIMITE_DE_MIDIA) return null;

    // "audio/ogg; codecs=opus" -> "audio/ogg"
    const mime = String(midia.info.mimetype ?? "application/octet-stream").split(";")[0].trim().toLowerCase();
    const nome = midia.info.fileName ?? undefined;

    const pedido = await fetch(`${EVA_STUDIO_URL}/api/internal/media`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Secret": INTERNAL_API_SECRET },
      body: JSON.stringify({ agentId, mime, size: buffer.length, name: nome }),
    });
    if (!pedido.ok) return null;
    const autorizacao = await pedido.json();

    const form = new FormData();
    form.append("cacheControl", "3600");
    form.append("", new Blob([buffer], { type: mime }));
    const envio = await fetch(autorizacao.uploadUrl, { method: "PUT", body: form });
    if (!envio.ok) return null;

    return {
      path: autorizacao.path,
      type: midia.tipo === "sticker" ? "sticker" : autorizacao.type,
      mime,
      name: nome,
      size: buffer.length,
    };
  } catch (err) {
    logger.error({ err, agentId }, "Falha ao guardar mídia recebida");
    return null;
  }
}

// Toque em botão/lista chega num formato especial, não como texto — extrai o
// id da opção selecionada (o "gatilho") em vez do texto livre.
function extractOptionId(msg) {
  const m = msg.message;
  return m?.buttonsResponseMessage?.selectedButtonId ?? m?.listResponseMessage?.singleSelectReply?.selectedRowId ?? null;
}

// Fala com o motor de fluxo no app principal (Next.js/Vercel) — o worker não
// decide mais nada sozinho sobre o que responder, só repassa mensagens.
async function advanceViaEngine(agentId, contactId, { text, optionId, media, externalId, canalId, semResposta, nomeDoContato, autor }) {
  try {
    // canalId vai junto no modo canal: canal sem agente ainda é registrado
    // no app (Conversas), só não responde. Falha do app tenta de novo (motor.js).
    return await chamarMotor(`${EVA_STUDIO_URL}/api/conversations/message`, INTERNAL_API_SECRET, {
      agentId, canalId, channel: "whatsapp_qr", contactId, text, optionId, media, externalId, semResposta, nomeDoContato, autor,
    });
  } catch (err) {
    logger.error({ err, agentId }, "Falha ao chamar o motor de fluxo");
    return [];
  }
}

// Nome do grupo (assunto), com cache de 1 h: buscar a cada mensagem pesaria
// no WhatsApp. Falha não derruba nada: o grupo fica sem nome por enquanto.
const nomesDeGrupo = new Map();
async function nomeDoGrupo(sock, jid) {
  const guardado = nomesDeGrupo.get(jid);
  if (guardado && Date.now() - guardado.em < 3600_000) return guardado.nome;
  try {
    const nome = (await sock.groupMetadata(jid))?.subject || undefined;
    nomesDeGrupo.set(jid, { nome, em: Date.now() });
    return nome;
  } catch (err) {
    logger.warn({ err, jid }, "Não foi possível ler o nome do grupo");
    return guardado?.nome;
  }
}

async function setConnectionState(chave, patch) {
  // Sem o SQL 2026-11-07 as colunas novas não existem: some com elas do update.
  if (!TEM_PAREAMENTO) patch = Object.fromEntries(Object.entries(patch).filter(([campo]) => !COLUNAS_DE_PAREAMENTO.includes(campo)));
  await gravarEstado(pool, MODO, chave, patch);
}

// Sessões que já pediram o código de pareamento neste socket (um pedido por socket;
// o QR/código expira e o socket novo pede outro).
const pareamentoPedido = new Set();

// Lista de grupos do número no banco. Agrupa rajadas de eventos numa leitura só.
const sincGrupos = new Map(); // chave -> timeout
function agendarSincDeGrupos(chave, sock, atrasoMs = 3000) {
  if (!TEM_GRUPOS || MODO !== "canal") return;
  clearTimeout(sincGrupos.get(chave));
  sincGrupos.set(
    chave,
    setTimeout(async () => {
      sincGrupos.delete(chave);
      try {
        const total = await sincronizarGrupos(pool, chave, gruposParaLinhas(await sock.groupFetchAllParticipating()));
        logger.info({ chave, total }, "Grupos sincronizados");
      } catch (err) {
        logger.warn({ err, chave }, "Não deu para sincronizar os grupos");
      }
    }, atrasoMs)
  );
}

// Manda uma mensagem — texto puro, ou com botões nativos do WhatsApp se a
// resposta do motor trouxer opções (bloco de Captura com menu). Compatibilidade
// de botão nativo varia por versão do WhatsApp do destinatário; por isso o
// texto já vem numerado também, como plano B (ver flow-engine.ts, que aceita
// resposta por número ou por rótulo, não só pelo toque no botão).
// Devolve o id que o WhatsApp deu à mensagem (para os tiques, ver entrega.js).
// `citar`: no grupo, o primeiro balão sai como resposta (reply) à mensagem de quem chamou.
async function sendReply(sock, jid, message, citar) {
  const opcoes = citar ? { quoted: citar } : undefined;
  // Balões seguintes de uma resposta da IA: "digitando…" antes (ver respostaDaIa no motor).
  if (message.digitando) {
    await sock.sendPresenceUpdate("composing", jid).catch(() => {});
    await new Promise((r) => setTimeout(r, message.digitando));
  }
  if (message.media) return enviarMidia(sock, jid, message, opcoes);
  // Pino nativo (Bloco do Studio). Pedido de localização e carrossel não existem aqui: vai o texto.
  if (message.location) {
    const { latitude, longitude, name, address } = message.location;
    const local = { degreesLatitude: latitude, degreesLongitude: longitude, name, address };
    return (await sock.sendMessage(jid, { location: local }, opcoes))?.key?.id ?? null;
  }
  if (!message.options || message.options.length === 0) {
    return (await sock.sendMessage(jid, { text: message.text }, opcoes))?.key?.id ?? null;
  }
  const numbered = message.options.map((o, i) => `${i + 1}. ${o.label}`).join("\n");
  try {
    const enviada = await sock.sendMessage(jid, {
      text: `${message.text}\n\n${numbered}`,
      footer: "Toque numa opção ou digite o número",
      buttons: message.options.slice(0, 3).map((o) => ({ buttonId: o.id, buttonText: { displayText: o.label }, type: 1 })),
      headerType: 1,
    }, opcoes);
    return enviada?.key?.id ?? null;
  } catch {
    return (await sock.sendMessage(jid, { text: `${message.text}\n\n${numbered}` }, opcoes))?.key?.id ?? null;
  }
}

// Tipo do arquivo pela extensão da URL: documento e áudio precisam dele no Baileys.
const MIMES = { pdf: "application/pdf", mp3: "audio/mpeg", ogg: "audio/ogg", m4a: "audio/mp4", mp4: "video/mp4", doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", csv: "text/csv", txt: "text/plain" };
function mimeDaUrl(url, padrao) {
  const ext = String(url).split("?")[0].split(".").pop().toLowerCase();
  return MIMES[ext] ?? padrao;
}

/** Mídia do Bloco do Studio: arquivo por URL; o texto vai de legenda (áudio e figurinha não aceitam legenda). */
async function enviarMidia(sock, jid, message, opcoes) {
  const { type, url, name } = message.media;
  const conteudo = { [type]: { url } };
  const semLegenda = type === "audio" || type === "sticker";
  if (message.text && !semLegenda) conteudo.caption = message.text;
  if (type === "document") {
    conteudo.fileName = name || String(url).split("?")[0].split("/").pop() || "arquivo";
    conteudo.mimetype = mimeDaUrl(url, "application/octet-stream");
  }
  if (type === "audio") conteudo.mimetype = mimeDaUrl(url, "audio/mp4");
  const id = (await sock.sendMessage(jid, conteudo, opcoes))?.key?.id ?? null;
  if (message.text && semLegenda) await sock.sendMessage(jid, { text: message.text });
  return id;
}

/** Envia a resposta do agente e anota o id dela; anotar falhar não derruba o envio. */
async function enviarResposta(sock, jid, reply, agentId, contactId, citar) {
  const id = await sendReply(sock, jid, reply, citar);
  if (id && agentId) {
    await anotarIdDaResposta(pool, { agentId, contactId, texto: reply.text, id }).catch((err) =>
      logger.warn({ err }, "Falha ao anotar id da resposta")
    );
  }
}

// Quedas seguidas de cada sessão sem chegar a abrir (para esperar mais a cada vez).
const quedas = new Map();

// Mensagens enviadas e tentativas de reenvio: quem recebe e não decifrou pede de novo
// (senão fica "Aguardando mensagem" até a pessoa responder). Ver retentativa.js.
const enviadas = criarMemoriaDeEnviadas();
const tentativasDeReenvio = cacheSimples();

async function startSession(chave) {
  if (sessions.has(chave)) return;
  sessions.set(chave, { starting: true });

  let state, saveCreds, sock;
  try {
    ({ state, saveCreds } = await loadAuthState(pool, chave, MODO));
    const { version } = await fetchLatestBaileysVersion();
    sock = makeWASocket({
      version,
      auth: state,
      logger,
      printQRInTerminal: false,
      msgRetryCounterCache: tentativasDeReenvio,
      getMessage: (key) => mensagemParaReenvio(pool, enviadas, key).catch(() => undefined),
    });
  } catch (err) {
    // Sem isto o "starting" ficava para sempre: o polling e a reconexão pulavam
    // o canal, e a tela culpava o worker, que estava vivo.
    sessions.delete(chave);
    await setConnectionState(chave, { status: "requesting", qrDataUrl: null, lastError: "Não deu para abrir a sessão, tentando de novo..." }).catch(() => {});
    throw err;
  }

  sessions.set(chave, { sock });

  sock.ev.on("creds.update", saveCreds);
  sock.ev.on("messages.upsert", ({ messages }) => {
    for (const m of messages ?? []) enviadas.lembrar(m);
  });

  // Entrou, saiu ou renomearam um grupo: a lista do banco acompanha.
  sock.ev.on("groups.upsert", () => agendarSincDeGrupos(chave, sock));
  sock.ev.on("groups.update", () => agendarSincDeGrupos(chave, sock));

  // Recibos das mensagens que mandamos: entregue, lida (tiques e placar dos disparos).
  sock.ev.on("messages.update", async (updates) => {
    for (const { key, update } of updates) {
      const status = key?.fromMe ? statusDoRecibo(update?.status) : null;
      if (!status || !key.id) continue;
      await aplicarRecibo(pool, key.id, status).catch((err) => logger.warn({ err }, "Falha ao gravar recibo"));
    }
  });

  // Em grupo o recibo vem por participante, em outro evento.
  sock.ev.on("message-receipt.update", (updates) => {
    if (!HAS_GROUP_CAMPAIGNS) return;
    for (const { key, receipt } of updates) {
      if (key?.fromMe && key.remoteJid?.endsWith("@g.us")) groupReceipts.add(key.id, receipt?.userJid, !!receipt?.readTimestamp);
    }
  });

  sock.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      // Pareamento por código: a pessoa informou o número na tela. Em vez do QR,
      // pede ao WhatsApp o código de 8 dígitos desse número (digitado no celular
      // em Aparelhos conectados > Conectar com número de telefone).
      const numero = TEM_PAREAMENTO && !state.creds?.registered ? await numeroDoPareamento(pool, chave).catch(() => null) : null;
      if (numero) {
        if (!pareamentoPedido.has(chave)) {
          pareamentoPedido.add(chave);
          try {
            const codigo = await sock.requestPairingCode(numero);
            await setConnectionState(chave, { status: "qr_pending", qrDataUrl: null, pairingCode: codigo, lastError: null });
          } catch (err) {
            pareamentoPedido.delete(chave);
            logger.warn({ err, chave }, "Não deu para pedir o código de pareamento");
            await setConnectionState(chave, { status: "qr_pending", qrDataUrl: null, pairingCode: null, lastError: "O WhatsApp não gerou o código. Confira o número (com DDI) e tente de novo." });
          }
        }
      } else {
        const qrDataUrl = await QRCode.toDataURL(qr);
        await setConnectionState(chave, { status: "qr_pending", qrDataUrl, pairingCode: null });
      }
    }

    if (connection === "open") {
      abertas.add(chave);
      quedas.delete(chave);
      pareamentoPedido.delete(chave);
      const phoneNumber = sock.user?.id?.split(":")[0]?.split("@")[0] ?? null;
      await setConnectionState(chave, {
        status: "connected",
        qrDataUrl: null,
        phoneNumber,
        lastError: null,
        pairingPhone: null,
        pairingCode: null,
        reconnectAttempts: 0,
        lastConnectedAt: new Date(),
      });
      logger.info({ chave, phoneNumber }, "WhatsApp conectado");
      agendarSincDeGrupos(chave, sock, 2000);
      if (HAS_GROUP_CAMPAIGNS) await saveChannelProfile(pool, chave, sock).catch((err) => logger.warn({ err, chave }, "Não deu para guardar o perfil do chip"));
    }

    if (connection === "close") {
      abertas.delete(chave);
      sessions.delete(chave);
      pareamentoPedido.delete(chave);
      clearTimeout(sincGrupos.get(chave));
      sincGrupos.delete(chave);
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = statusCode === DisconnectReason.loggedOut;

      // Regras em desconexao.js: logout limpa; sessão assumida por outro worker
      // só sai da memória; número recusado para; o resto reconecta, esperando
      // mais a cada queda.
      const tentativas = quedas.get(chave) ?? 0;
      const decisao = loggedOut ? { acao: "logout" } : decidirReconexao(statusCode, { pareado: !!state.creds?.registered, tentativas });
      if (decisao.acao === "logout" || decisao.acao === "parar") {
        // Sessão encerrada de vez (ban/logout/recusa): a fila de disparo deste chip falha agora.
        const falhos = await falharPendentesDoChip(pool, MODO, chave).catch((err) => {
          logger.error({ err, chave }, "Falha ao marcar a fila do chip que caiu");
          return [];
        });
        for (const f of falhos) await somarNoDisparo(pool, f.broadcastId, f.variantId, "failedCount");
        if (falhos.length) logger.warn({ chave, itens: falhos.length }, "Fila de disparo do chip marcada como falha");
      }
      if (decisao.acao === "logout") {
        quedas.delete(chave);
        await limparSessao(pool, MODO, chave);
        logger.info({ chave }, "WhatsApp desconectado (logout)");
      } else if (decisao.acao === "largar") {
        quedas.delete(chave);
        logger.warn({ chave, statusCode }, "Sessão assumida por outro worker; largando sem mexer no estado");
      } else if (decisao.acao === "parar") {
        quedas.delete(chave);
        logger.warn({ chave, statusCode }, "Sessão parada");
        await setConnectionState(chave, { status: "disconnected", qrDataUrl: null, pairingCode: null, lastError: decisao.erro, lastDisconnectedAt: new Date() });
      } else {
        if (decisao.erro) quedas.set(chave, tentativas + 1);
        logger.warn({ chave, statusCode, atrasoMs: decisao.atrasoMs }, decisao.erro ? "Conexão caiu" : "Sessão reiniciando (normal)");
        // O QR da sessão que caiu já não vale: sai da tela até vir o novo.
        // Quedas seguidas e hora da última queda: a tela mostra "tentando de novo (n)" e o alerta usa a hora.
        const historico = decisao.erro ? { reconnectAttempts: tentativas + 1, lastDisconnectedAt: new Date() } : {};
        await setConnectionState(chave, { status: "requesting", qrDataUrl: null, pairingCode: null, lastError: decisao.erro, ...historico });
        setTimeout(() => startSession(chave).catch((err) => logger.error({ err, chave }, "Falha ao reconectar")), decisao.atrasoMs);
      }
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;
    for (const bruta of messages) {
      if (bruta.key.fromMe || !bruta.message) continue;
      // Temporária e visualização única chegam embrulhadas (ver tipos.js).
      const msg = { ...bruta, message: desembrulhar(bruta.message) };
      // Status, transmissão e canal ficam de fora; grupo entra, e o agente só
      // responde nele quando marcam o número ou respondem a uma mensagem dele.
      const jidDaMensagem = msg.key.remoteJid ?? "";
      const modoGrupo = MODO === "canal" && TEM_GRUPOS && jidDaMensagem.endsWith("@g.us") ? await modoDoGrupo(pool, chave, jidDaMensagem) : "mention";
      const analise = analisarMensagem(msg, sock.user, modoGrupo);
      if (!analise) continue;
      const { contato, grupo, responder } = analise;
      logarAnuncio(msg.message);
      const optionId = extractOptionId(msg);
      let text = textoDaMensagem(msg.message);
      const midia = extractMedia(msg);
      if (!optionId && !text && !midia) continue;

      // Foto, áudio, documento: antes o worker ignorava tudo que não fosse
      // texto, e o que o cliente mandava de arquivo sumia sem rastro.
      // O agente é lido a cada mensagem: no modo canal ele pode ter mudado
      // (aba Canais do agente) sem a sessão reiniciar.
      const agentId = await agenteDaSessao(pool, MODO, chave);
      const canalId = MODO === "canal" ? chave : undefined;

      let anexo;
      if (midia && !optionId) {
        // Sem agente não há contrato a quem guardar o arquivo: fica só o rótulo.
        anexo = agentId ? await guardarMidia(agentId, sock, msg, midia) : null;
        const rotulo = ROTULO_DE_MIDIA[midia.tipo] ?? "Anexo";
        text = text || `[${rotulo}]`;
        if (!anexo) text = `${text} (não foi possível baixar o arquivo)`;
      }
      if (!optionId) text = comCitacao(trechoCitado(msg.message), text);

      // A resposta vai para onde a mensagem veio (o lid, se veio por lid); a ficha fica com o número.
      const remoteJid = msg.key.remoteJid;
      if (grupo) text = semMencaoAoAgente(text, sock.user);
      // No grupo, quem chamou o agente agora (a IA responde a essa pessoa).
      const autor = grupo ? msg.pushName || usuarioDoJid(msg.key.participant) : undefined;
      const replies = await advanceViaEngine(agentId, contato, {
        // No grupo, cada mensagem diz quem mandou (a conversa é do grupo todo).
        text: grupo && autor ? `${autor}: ${text ?? ""}` : text,
        autor: grupo && responder ? autor : undefined,
        semResposta: !responder,
        nomeDoContato: grupo ? await nomeDoGrupo(sock, contato) : undefined,
        optionId,
        media: anexo,
        externalId: msg.key.id,
        canalId,
      });
      for (const [i, reply] of replies.entries()) {
        await enviarResposta(sock, remoteJid, reply, agentId, contato, grupo && i === 0 ? bruta : undefined);
      }
    }
  });
}

async function stopSession(chave) {
  const session = sessions.get(chave);
  if (session?.sock) {
    try {
      await session.sock.logout();
    } catch (err) {
      logger.warn({ err, chave }, "Erro ao fazer logout, limpando mesmo assim");
    }
  }
  sessions.delete(chave);
  await limparSessao(pool, MODO, chave);
}

async function pollForWork() {
  try {
    const rows = await sessoesPendentes(pool, MODO);
    for (const row of rows) {
      if (row.status === "requesting" && !sessions.has(row.chave)) {
        startSession(row.chave).catch((err) => logger.error({ err, chave: row.chave }, "Falha ao iniciar sessão"));
      }
      if (row.status === "logging_out") {
        stopSession(row.chave).catch((err) => logger.error({ err, chave: row.chave }, "Falha ao encerrar sessão"));
      }
    }
  } catch (err) {
    logger.error({ err }, "Erro no polling");
  }
}

// Blocos "Esperar" ficam parados até alguém escrever de novo (o motor só
// reage a eventos). Como esse worker fica ligado 24/7, aproveita o mesmo
// polling pra cutucar as conversas cujo prazo já venceu, sem precisar de
// mensagem nova do contato.
let resumindo = false;
async function resumeDueWaits() {
  // Mesma trava do drenando: uma rodada lenta (IA com 429) não pode se
  // sobrepor à seguinte e mandar o follow-up duas vezes.
  if (resumindo) return;
  resumindo = true;
  try {
    const { rows } = await pool.query(
      `select id, "agentId", "contactId", variables->>'__wait_until' as prazo from eva_studio_conversations
       where channel = 'whatsapp_qr' and status = 'active'
         and variables ? '__wait_until'
         and (variables->>'__wait_until')::timestamptz <= now()`
    );
    for (const row of rows) {
      const chave = await sessaoDoAgente(pool, MODO, row.agentId);
      const session = chave ? sessions.get(chave) : null;
      if (!session?.sock) continue;
      if (!(await reivindicarEspera(pool, row.id, row.prazo))) continue; // outro worker já retomou
      const replies = await advanceViaEngine(row.agentId, row.contactId, {});
      for (const reply of replies) {
        await enviarResposta(session.sock, row.contactId, reply, row.agentId, row.contactId);
      }
    }
  } catch (err) {
    logger.error({ err }, "Erro ao retomar esperas vencidas");
  } finally {
    resumindo = false;
  }
}

// Drena a fila de saída (respostas manuais de atendente + disparos em
// massa) pro WhatsApp via QR — o app principal grava aqui porque ele não
// segura o socket do Baileys (ver eva_studio_outbound_queue no schema).
// Os itens são reivindicados com FOR UPDATE SKIP LOCKED (ver fila.js), e o
// placar do disparo/variante é somado aqui, quando sai de verdade — o app só
// soma o que ele mesmo mandou direto.
let drenando = false;
async function drainOutboundQueue() {
  // setInterval não espera a rodada anterior: sem isto, uma rodada lenta
  // (mídia grande) se sobreporia à seguinte no mesmo processo.
  if (drenando) return;
  drenando = true;
  try {
    await expirarTravados(pool, MINUTOS_TRAVADO);
    // O item guarda o agente; a sessão é a do canal QR que ele atende agora.
    const chaves = new Map();
    const sessaoDe = async (agentId) => {
      if (!chaves.has(agentId)) chaves.set(agentId, await sessaoDoAgente(pool, MODO, agentId));
      const chave = chaves.get(agentId);
      return chave ? sessions.get(chave) : null;
    };

    // Chip voltando de deploy ou queda: a fila dele espera a conexão abrir.
    const parados = await agentesEmReconexao(pool, MODO, [...abertas]);

    // Atendimento (sem disparo): sai na hora.
    for (const row of await reivindicarItens(pool, 20, parados)) await enviarItem(row, await sessaoDe(row.agentId));

    // Disparo: 1 item por agente (chip) por vez, com pausa sorteada e limite diário (ritmo.js).
    const agora = Date.now();
    for (const agentId of await agentesComDisparo(pool)) {
      if (parados.includes(agentId)) continue;
      if ((proximoDisparo.get(agentId) ?? 0) > agora) continue;
      if ((await soltosHoje(pool, agentId)) >= RITMO.limiteDia) continue;
      const row = await reivindicarDoDisparo(pool, agentId);
      if (!row) continue;
      proximoDisparo.set(agentId, agora + pausaMs(RITMO.pausaMinS, RITMO.pausaMaxS));
      await enviarItem(row, await sessaoDe(agentId), true);
    }
  } catch (err) {
    logger.error({ err }, "Erro ao drenar fila de saída");
  } finally {
    drenando = false;
  }
}

/** agentId -> quando o próximo item de disparo dele pode sair (ms). */
const proximoDisparo = new Map();

async function enviarItem(row, session, doDisparo = false) {
  if (!session?.sock) {
    await marcarFalha(pool, row, "WhatsApp não conectado (o chip caiu ou foi desconectado)");
    return;
  }
  let idNoWhatsApp = null;
  try {
    // Lista manual vem como número puro; o WhatsApp quer o jid.
    const destino = paraJid(row.contactId);
    if (!destino) throw new Error("Número inválido");
    row = { ...row, contactId: destino };
    if (doDisparo && destino.endsWith("@s.whatsapp.net")) {
      const [conferido] = await session.sock.onWhatsApp(destino.split("@")[0]);
      if (!conferido?.exists) throw new Error("Número sem WhatsApp");
      // shortcut: o jid conferido pode diferir (9º dígito); a resposta do contato pode abrir outra conversa. Ok por enquanto.
      row = { ...row, contactId: conferido.jid || destino };
    }
    // Se o WhatsApp não devolver os dados do grupo, tenta enviar mesmo assim.
    if (doDisparo && destino.endsWith("@g.us") && !canPost(await session.sock.groupMetadata(destino).catch(() => null), session.sock.user)) {
      throw new Error("Só administradores podem enviar neste grupo. Torne este chip administrador.");
    }
    const contextInfo = HAS_GROUP_CAMPAIGNS && row.broadcastId ? await forwardedContext(pool, row.broadcastId) : null;
    const comEtiqueta = (conteudo) => (contextInfo ? { ...conteudo, contextInfo } : conteudo);
    if (row.mediaPath) {
      // O arquivo vive no storage do app; ele devolve um link temporário.
      const r = await fetch(
        `${EVA_STUDIO_URL}/api/internal/media?path=${encodeURIComponent(row.mediaPath)}`,
        { headers: { "X-Internal-Secret": INTERNAL_API_SECRET } }
      );
      if (!r.ok) throw new Error("não consegui buscar o arquivo");
      const { url } = await r.json();

      const legenda = row.text || undefined;
      let conteudo;
      if (row.mediaType === "image") conteudo = { image: { url }, caption: legenda };
      else if (row.mediaType === "video") conteudo = { video: { url }, caption: legenda };
      // Áudio sai como nota de voz (gravado agora), não como arquivo; ver voz.js.
      else if (row.mediaType === "audio") conteudo = await conteudoDeVoz(url, row.mediaMime);
      else if (row.mediaType === "sticker") conteudo = { sticker: { url } };
      else conteudo = { document: { url }, mimetype: row.mediaMime || "application/octet-stream", fileName: row.mediaName || "arquivo", caption: legenda };

      idNoWhatsApp = (await session.sock.sendMessage(row.contactId, comEtiqueta(conteudo)))?.key?.id ?? null;
      // Áudio e figurinha não levam legenda: o texto vai em mensagem à parte.
      if (legenda && (row.mediaType === "audio" || row.mediaType === "sticker")) {
        await session.sock.sendMessage(row.contactId, comEtiqueta({ text: legenda }));
      }
    } else {
      idNoWhatsApp = (await session.sock.sendMessage(row.contactId, comEtiqueta({ text: row.text })))?.key?.id ?? null;
    }
    await marcarEnviado(pool, row, idNoWhatsApp);
  } catch (err) {
    await marcarFalha(pool, row, String(err?.message ?? err));
  }
}

async function resumeConnectedSessions() {
  for (const chave of await sessoesConectadas(pool, MODO)) {
    startSession(chave).catch((err) => logger.error({ err, chave }, "Falha ao retomar sessão"));
  }
}

// Relógio das sequências (drip) e dos disparos agendados. Quem faz o trabalho
// é o app (a rota /api/internal/scheduler), porque é lá que vivem as regras de
// janela de 24h, modelo aprovado e envio pela Graph API. O worker só entra
// aqui como batida de relógio: a Vercel no plano grátis dá cron 1x por dia, e
// esse processo já fica ligado o tempo todo de qualquer forma.
async function tickScheduler() {
  try {
    const res = await fetch(EVA_STUDIO_URL + "/api/internal/scheduler", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Secret": INTERNAL_API_SECRET },
    });
    if (!res.ok) {
      logger.warn({ status: res.status }, "Scheduler respondeu com erro");
      return;
    }
    const data = await res.json();
    const entregues =
      (data.sequences?.delivered ?? 0) + (data.broadcasts?.sent ?? 0) + (data.broadcasts?.queued ?? 0);
    if (entregues > 0) logger.info(data, "Scheduler entregou mensagens");
  } catch (err) {
    logger.error({ err }, "Erro ao chamar o scheduler");
  }
}

http
  .createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain" });
    // Commit em execução (o Render preenche RENDER_GIT_COMMIT): confere se o deploy pegou.
    res.end(`eva-studio whatsapp worker ok ${(process.env.RENDER_GIT_COMMIT ?? "").slice(0, 7)}\n`);
  })
  .listen(process.env.PORT || 3010, () => {
    logger.info(`Health check ouvindo na porta ${process.env.PORT || 3010}`);
  });

// No deploy o Render sobe esta instância enquanto a anterior ainda está
// conectada; duas conexões do mesmo chip gravam as chaves de criptografia por
// cima uma da outra e quem recebe fica com "Aguardando mensagem". O health
// check já responde (o Render derruba a velha) e só depois abrimos as sessões.
const ESPERA_INICIAL_S = Number(process.env.WORKER_ESPERA_INICIAL_S ?? (process.env.RENDER ? 45 : 0));
if (ESPERA_INICIAL_S > 0) {
  logger.warn({ segundos: ESPERA_INICIAL_S }, "Esperando a instância anterior sair antes de conectar");
  await new Promise((r) => setTimeout(r, ESPERA_INICIAL_S * 1000));
}

// Decide o modo antes de qualquer sessão: com a tabela de canais, uma sessão
// por canal; sem ela, por agente (como antes do SQL 2026-10-22).
MODO = await detectarModo(pool);
TEM_GRUPOS = MODO === "canal" && (await temTabelaDeGrupos(pool));
TEM_PAREAMENTO = MODO === "canal" && (await temColunasDePareamento(pool));
HAS_GROUP_CAMPAIGNS = MODO === "canal" && (await hasGroupCampaigns(pool));
logger.warn({ modo: MODO, campanhas: HAS_GROUP_CAMPAIGNS, grupos: TEM_GRUPOS, pareamento: TEM_PAREAMENTO }, "Worker do WhatsApp por QR subindo");
await resumeConnectedSessions();
setInterval(pollForWork, 4000);
setInterval(resumeDueWaits, 15000);
setInterval(drainOutboundQueue, 4000);
if (HAS_GROUP_CAMPAIGNS) setInterval(() => groupReceipts.flush().catch((err) => logger.warn({ err }, "Falha ao gravar recibos de grupo")), 5000);
// 60s: passo de régua e disparo agendado são medidos em minutos, não em
// segundos — varrer mais rápido só gastaria conexão do banco à toa.
setInterval(tickScheduler, 60000);
