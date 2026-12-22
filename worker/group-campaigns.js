// Campanhas de grupos no worker (SQL 2026-12-22-group-campaigns.sql):
// etiqueta "Encaminhada", quem do grupo recebeu e leu, e nome/foto do chip.
//
// Separado do index.js para ser testável sem subir o Baileys. Sem as tabelas
// (decidido na subida) nada disto roda e o worker segue como antes.
import { createHash } from "node:crypto";
import { aplicarRecibo } from "./entrega.js";

export async function hasGroupCampaigns(pool) {
  const { rows } = await pool.query(`select to_regclass('public.eva_studio_group_message_receipts') as t`);
  return !!rows[0]?.t;
}

/** contextInfo da etiqueta "Encaminhada", ou null quando a mensagem sai como escrita na hora. */
export async function forwardedContext(pool, broadcastId) {
  const { rows } = await pool.query(
    `select d.forwarded from eva_studio_group_dispatch_broadcasts b
       join eva_studio_group_dispatches d on d.id = b."dispatchId" where b."broadcastId" = $1`,
    [broadcastId]
  );
  return rows[0]?.forwarded ? { isForwarded: true, forwardingScore: 1 } : null;
}

const user = (jid) => String(jid ?? "").split("@")[0].split(":")[0];

/**
 * O número pode escrever neste grupo? Em grupo "só administradores enviam" o
 * WhatsApp descarta a mensagem sem avisar, e ela apareceria como enviada.
 * @param {{ announce?: boolean, participants?: { id?: string, lid?: string, admin?: string | null }[] }} group
 * @param {{ id?: string, lid?: string } | undefined} me
 */
export function canPost(group, me) {
  if (!group?.announce) return true;
  const mine = new Set([user(me?.id), user(me?.lid)].filter(Boolean));
  const self = (group.participants ?? []).find((p) => mine.has(user(p.id)) || mine.has(user(p.lid)));
  return self ? !!self.admin : true; // não me achei na lista: deixa o WhatsApp decidir
}

/**
 * Recibos de grupo chegam um por participante (grupo de mil pessoas = mil
 * recibos em segundos): junta em memória e grava em lote. O lote espera uma
 * rodada antes de ser gravado, porque o recibo pode chegar antes de o item da
 * fila ganhar o id do WhatsApp.
 */
export function createReceiptBuffer(pool) {
  let fresh = new Map(); // `${id}|${participante}` -> { id, participant, read }
  let waiting = new Map();
  let flushing = false;

  return {
    add(id, participantJid, read) {
      if (!id || !participantJid) return;
      const participant = createHash("sha256").update(user(participantJid)).digest("hex").slice(0, 32);
      const key = `${id}|${participant}`;
      fresh.set(key, { id, participant, read: read || !!fresh.get(key)?.read });
    },
    async flush() {
      if (flushing) return;
      flushing = true;
      const batch = [...waiting.values()];
      waiting = fresh;
      fresh = new Map();
      try {
        if (batch.length === 0) return;
        const { rows } = await pool.query(
          `insert into eva_studio_group_message_receipts ("queueItemId", "participantHash", "deliveredAt", "readAt")
           select q.id, r.participant, now(), case when r.read then now() end
             from unnest($1::text[], $2::text[], $3::boolean[]) as r(id, participant, read)
             join eva_studio_outbound_queue q on q."externalId" = r.id and q."broadcastId" is not null
           on conflict ("queueItemId", "participantHash")
             do update set "readAt" = coalesce(eva_studio_group_message_receipts."readAt", excluded."readAt")
           returning "queueItemId"`,
          [batch.map((b) => b.id), batch.map((b) => b.participant), batch.map((b) => b.read)]
        );
        // Para o placar do disparo e a qualidade do chip, o grupo inteiro conta como um destino entregue.
        if (rows.length > 0) for (const id of new Set(batch.map((b) => b.id))) await aplicarRecibo(pool, id, "delivered");
      } catch (err) {
        // Banco fora: o lote volta para a fila. O mais novo ganha se já houver o mesmo participante.
        for (const b of batch) {
          const key = `${b.id}|${b.participant}`;
          waiting.set(key, { ...b, read: b.read || !!waiting.get(key)?.read });
        }
        throw err;
      } finally {
        flushing = false;
      }
    },
  };
}

const MAX_PHOTO = 200 * 1024;

/** Guarda nome e foto do WhatsApp do chip. A URL da foto vence, então vai o arquivo (miniatura). */
export async function saveChannelProfile(pool, channelId, sock, download = fetch) {
  let photo = null;
  // Sem foto ou foto privada o WhatsApp responde erro: fica só o nome.
  const url = await sock.profilePictureUrl(sock.user.id, "preview").catch(() => null);
  if (url) {
    const r = await download(url).catch(() => null);
    const type = r?.headers.get("content-type") ?? "";
    const body = r?.ok && type.startsWith("image/") ? Buffer.from(await r.arrayBuffer()) : null;
    if (body && body.length <= MAX_PHOTO) photo = `data:${type.split(";")[0]};base64,${body.toString("base64")}`;
  }
  await pool.query(
    `insert into eva_studio_channel_profiles ("channelId", name, photo, "updatedAt") values ($1, $2, $3, now())
     on conflict ("channelId") do update set
       name = case when excluded.name <> '' then excluded.name else eva_studio_channel_profiles.name end,
       photo = excluded.photo, "updatedAt" = now()`,
    [channelId, String(sock.user?.name ?? "").slice(0, 80), photo]
  );
}
