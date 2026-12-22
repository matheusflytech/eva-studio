import "server-only";
import { randomInt } from "node:crypto";
import { prisma } from "@/lib/db/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { CODE_ALPHABET } from "@/lib/marketing/touch";
import { validarHorario, type Resultado } from "@/lib/server/agendamento";
import { runBroadcast } from "@/lib/server/broadcast-runner";
import { ativarCanal } from "@/lib/server/canais/ativacao";
import { baseDoApp } from "@/lib/server/email/descadastro";
import { caminhoDaOrg } from "@/lib/server/storage";
import { dispatchStatus, fillDays, messageWithLink, planDispatch, targetStatus, validUrl } from "@/lib/group-campaigns/rules";
import type { Campaign, CampaignsPayload, Dispatch, DispatchesPayload, DispatchTarget } from "@/lib/group-campaigns/types";

// ---------------------------------------------------------------------------
// Campanhas de grupos: uma mensagem para vários grupos, de um ou mais chips.
//
// Cada chip vira um Broadcast comum (mesma fila, mesmo relógio, mesmo ritmo e
// limite diário do worker). Aqui ficam só o conjunto, o link e as métricas.
// ---------------------------------------------------------------------------

const MAX_TEXT = 4000;
const MAX_DISPATCHES = 200;
const MEDIA_TYPES = new Set(["image", "video", "audio"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const refuse = (status: 400 | 404 | 409, erro: string) => ({ ok: false as const, status, erro });
/** Sem a SQL 2026-12-22 as tabelas não existem: a rota responde isto em vez de erro 500. */
export const NOT_READY = "As campanhas de grupos ainda não foram ativadas no banco deste ambiente (SQL 2026-12-22-group-campaigns.sql).";
const isDuplicate = (e: unknown) => (e as { code?: unknown })?.code === "P2002";

async function onlineChannels(channelIds: string[]): Promise<Set<string>> {
  const rows = await prisma.canalWhatsAppQr.findMany({ where: { canalId: { in: channelIds }, status: "connected" }, select: { canalId: true } });
  return new Set(rows.map((r) => r.canalId));
}

export async function listCampaigns(orgId: string): Promise<CampaignsPayload> {
  const [campaigns, channels, groups] = await Promise.all([
    prisma.groupCampaign.findMany({ where: { orgId }, include: { groups: true }, orderBy: { createdAt: "desc" } }),
    prisma.canal.findMany({ where: { orgId, tipo: "whatsapp_qr" }, select: { id: true, rotulo: true }, orderBy: { createdAt: "asc" } }),
    prisma.whatsAppGroup.findMany({
      where: { orgId, present: true },
      select: { id: true, jid: true, channelId: true, subject: true, participantsCount: true },
      orderBy: { subject: "asc" },
    }),
  ]);
  const ids = channels.map((c) => c.id);
  const [online, profiles] = await Promise.all([onlineChannels(ids), prisma.channelProfile.findMany({ where: { channelId: { in: ids } } })]);
  const profileOf = new Map(profiles.map((p) => [p.channelId, p]));
  const present = new Set(groups.map((g) => g.id));
  return {
    available: true,
    chips: channels.map((c) => ({
      channelId: c.id,
      label: profileOf.get(c.id)?.name || c.rotulo,
      photo: profileOf.get(c.id)?.photo ?? null,
      connected: online.has(c.id),
    })),
    groups: groups.map((g) => ({ id: g.id, jid: g.jid, channelId: g.channelId, name: g.subject || "Grupo sem nome", members: g.participantsCount })),
    // Grupo de onde o chip saiu continua gravado (pode voltar), mas não aparece nem recebe.
    campaigns: campaigns.map((c) => ({ id: c.id, name: c.name, groupIds: c.groups.map((g) => g.groupId).filter((id) => present.has(id)) })),
  };
}

/** Cria (sem id) ou edita uma campanha. */
export async function saveCampaign(
  orgId: string,
  userId: string,
  input: { id?: string; name?: unknown; groupIds?: unknown }
): Promise<Resultado<{ campaign: Campaign }>> {
  const name = typeof input.name === "string" ? input.name.trim().slice(0, 80) : "";
  if (!name) return refuse(400, "Dê um nome para a campanha.");
  const groupIds = Array.isArray(input.groupIds) ? [...new Set(input.groupIds.map(String))].slice(0, 1000) : [];
  if (groupIds.length === 0) return refuse(400, "Escolha pelo menos um grupo.");
  const own = await prisma.whatsAppGroup.count({ where: { orgId, id: { in: groupIds } } });
  if (own !== groupIds.length) return refuse(400, "Um dos grupos não está mais disponível. Atualize a página.");

  const rows = groupIds.map((groupId) => ({ groupId }));
  if (!input.id) {
    const c = await prisma.groupCampaign.create({ data: { orgId, name, createdById: userId, groups: { create: rows } } });
    return { ok: true, campaign: { id: c.id, name, groupIds } };
  }
  const exists = await prisma.groupCampaign.findFirst({ where: { id: input.id, orgId }, select: { id: true } });
  if (!exists) return refuse(404, "Campanha não encontrada.");
  await prisma.groupCampaign.update({ where: { id: exists.id }, data: { name, groups: { deleteMany: {}, create: rows } } });
  return { ok: true, campaign: { id: exists.id, name, groupIds } };
}

/** Apaga a campanha. O histórico fica; com envio agendado ou saindo, recusa. */
export async function deleteCampaign(orgId: string, id: string): Promise<Resultado> {
  const active = await prisma.groupDispatchBroadcast.findMany({ where: { dispatch: { orgId, campaignId: id } }, select: { broadcastId: true } });
  const open = await prisma.broadcast.count({ where: { id: { in: active.map((a) => a.broadcastId) }, status: { in: ["scheduled", "sending"] } } });
  if (open > 0) return refuse(409, "Esta campanha tem mensagem agendada ou saindo. Cancele antes de apagar.");
  const r = await prisma.groupCampaign.deleteMany({ where: { id, orgId } });
  return r.count ? { ok: true } : refuse(404, "Campanha não encontrada.");
}

/**
 * Agente que manda por este chip. A fila e o worker acham o chip pelo agente;
 * chip recém-conectado ainda não tem um, então ganha um sem fluxo e sem
 * webhook: serve para disparar e não responde ninguém.
 */
async function agentForChannel(orgId: string, channel: { id: string; rotulo: string; agentId: string | null }): Promise<Resultado<{ agentId: string }>> {
  if (channel.agentId) return { ok: true, agentId: channel.agentId };
  const agent = await prisma.agent.create({
    data: { orgId, name: `Disparo ${channel.rotulo}`.slice(0, 80), description: "Criado para disparar por este chip. Não responde mensagens.", primaryChannel: "whatsapp_qr" },
    select: { id: true },
  });
  const linked = await ativarCanal(orgId, channel.id, agent.id);
  if (linked.ok) return { ok: true, agentId: agent.id };
  await prisma.agent.delete({ where: { id: agent.id } });
  return refuse(409, `Chip ${channel.rotulo}: ${linked.error}`);
}

export interface DispatchInput {
  id?: unknown;
  campaignId?: unknown;
  text?: unknown;
  media?: unknown;
  forwarded?: unknown;
  link?: unknown;
  scheduledAt?: unknown;
}

interface Content {
  text: string;
  media: { mediaPath: string; mediaType: string; mediaMime: string; mediaName: string | null } | null;
  forwarded: boolean;
  link: { label: string; url: string } | null;
}

function readContent(orgId: string, input: DispatchInput): Resultado<{ content: Content }> {
  const text = typeof input.text === "string" ? input.text.trim() : "";
  if (text.length > MAX_TEXT) return refuse(400, `A mensagem passa de ${MAX_TEXT} caracteres.`);

  const m = input.media && typeof input.media === "object" ? (input.media as Record<string, unknown>) : null;
  const media = m
    ? { mediaPath: String(m.path ?? ""), mediaType: String(m.type ?? ""), mediaMime: String(m.mime ?? "").slice(0, 120), mediaName: String(m.name ?? "").slice(0, 200) || null }
    : null;
  if (media && (!caminhoDaOrg(media.mediaPath, orgId) || !MEDIA_TYPES.has(media.mediaType))) {
    return refuse(400, "Use uma imagem, um vídeo ou um áudio.");
  }

  const l = input.link && typeof input.link === "object" ? (input.link as Record<string, unknown>) : null;
  const link = l ? { label: String(l.label ?? "").replace(/[*\n]/g, " ").trim().slice(0, 60), url: String(l.url ?? "").trim() } : null;
  if (link && !link.label) return refuse(400, "Dê um texto para o link.");
  if (link && (link.url.length > 2000 || !validUrl(link.url))) return refuse(400, "Informe o endereço completo do link, começando com https://.");

  if (!text && !media && !link) return refuse(400, "Escreva a mensagem ou anexe um arquivo.");
  return { ok: true, content: { text, media, forwarded: input.forwarded === true, link } };
}

type Created = Resultado<{ dispatchId: string }>;

export async function createDispatch(orgId: string, userId: string, input: DispatchInput): Promise<Created> {
  const id = String(input.id ?? "");
  if (!UUID.test(id)) return refuse(400, "Pedido inválido. Atualize a página.");
  const read = readContent(orgId, input);
  if (!read.ok) return read;

  const at = input.scheduledAt ? new Date(String(input.scheduledAt)) : null;
  const badTime = at ? validarHorario(at) : null;
  if (badTime) return refuse(400, badTime);

  const campaign = await prisma.groupCampaign.findFirst({ where: { id: String(input.campaignId ?? ""), orgId }, include: { groups: true } });
  if (!campaign) return refuse(404, "Campanha não encontrada.");
  const groups = await prisma.whatsAppGroup.findMany({
    where: { orgId, present: true, id: { in: campaign.groups.map((g) => g.groupId) } },
    select: { jid: true, channelId: true },
  });
  return send(orgId, userId, { id, campaignId: campaign.id, campaignName: campaign.name, resendOfId: null }, read.content, groups, at);
}

async function send(
  orgId: string,
  userId: string,
  head: { id: string; campaignId: string | null; campaignName: string; resendOfId: string | null },
  content: Content,
  groups: { jid: string; channelId: string }[],
  at: Date | null
): Promise<Created> {
  // Segundo clique (ou a rede repetindo o pedido): devolve o que já foi criado.
  const already = await prisma.groupDispatch.findFirst({ where: { id: head.id, orgId }, select: { id: true } });
  if (already) return { ok: true, dispatchId: already.id };
  if (groups.length === 0) return refuse(400, "Esta campanha não tem nenhum grupo disponível.");

  const channelIds = [...new Set(groups.map((g) => g.channelId))];
  const online = await onlineChannels(channelIds);
  if (!at && online.size === 0) return refuse(409, "Nenhum chip desta campanha está conectado. Reconecte em Chips e tente de novo.");
  const plan = planDispatch(groups, online);

  const channels = await prisma.canal.findMany({ where: { id: { in: plan.map((g) => g.channelId) }, orgId, tipo: "whatsapp_qr" }, select: { id: true, rotulo: true, agentId: true } });
  const senders: { channelId: string; agentId: string; jids: string[] }[] = [];
  for (const channel of channels) {
    const sender = await agentForChannel(orgId, channel);
    if (!sender.ok) return sender;
    senders.push({ channelId: channel.id, agentId: sender.agentId, jids: plan.filter((g) => g.channelId === channel.id).map((g) => g.jid) });
  }

  const linkCode = content.link ? Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("") : null;
  const text = messageWithLink(content.text, content.link && { label: content.link.label, url: `${baseDoApp()}/g/${linkCode}` });
  const broadcasts = senders.map((s) => ({ ...s, id: crypto.randomUUID() }));

  try {
    await prisma.$transaction([
      prisma.groupDispatch.create({
        data: {
          ...head,
          orgId,
          text: content.text,
          ...(content.media ?? {}),
          forwarded: content.forwarded,
          linkLabel: content.link?.label ?? null,
          linkUrl: content.link?.url ?? null,
          linkCode,
          scheduledAt: at,
          createdById: userId,
        },
      }),
      prisma.broadcast.createMany({
        data: broadcasts.map((b) => ({
          id: b.id,
          agentId: b.agentId,
          name: head.campaignName,
          channel: "whatsapp_qr",
          text,
          audience: "manual",
          manualRecipients: b.jids as unknown as Prisma.InputJsonValue,
          totalCount: b.jids.length,
          status: at ? "scheduled" : "sending",
          scheduledAt: at,
          createdById: userId,
          ...(content.media ?? {}),
        })),
      }),
      prisma.groupDispatchBroadcast.createMany({ data: broadcasts.map((b) => ({ broadcastId: b.id, dispatchId: head.id, channelId: b.channelId })) }),
    ]);
  } catch (e) {
    if (!isDuplicate(e)) throw e;
    // Dois pedidos ao mesmo tempo: o outro criou primeiro.
    const other = await prisma.groupDispatch.findFirst({
      where: { orgId, OR: [{ id: head.id }, ...(head.resendOfId ? [{ resendOfId: head.resendOfId }] : [])] },
      select: { id: true },
    });
    return other ? { ok: true, dispatchId: other.id } : refuse(409, "Não consegui criar o disparo. Tente de novo.");
  }

  if (!at) {
    for (const b of broadcasts) {
      // Já está gravado como "sending": se falhar aqui, o relógio continua daqui a um minuto.
      await runBroadcast(b.id).catch((e) => console.error("[group-campaigns] envio imediato falhou", e instanceof Error ? e.message : e));
    }
  }
  return { ok: true, dispatchId: head.id };
}

/** Cancela o que ainda não saiu. O que já foi para o grupo não volta. */
export async function cancelDispatch(orgId: string, id: string): Promise<Resultado> {
  const links = await prisma.groupDispatchBroadcast.findMany({ where: { dispatch: { id, orgId } }, select: { broadcastId: true } });
  if (links.length === 0) return refuse(404, "Disparo não encontrado.");
  const r = await prisma.broadcast.updateMany({
    where: { id: { in: links.map((l) => l.broadcastId) }, status: { in: ["scheduled", "sending"] } },
    data: { status: "canceled" },
  });
  return r.count ? { ok: true } : refuse(409, "Este disparo já terminou.");
}

/** Manda de novo só para os grupos que falharam, por um chip conectado. Uma vez por disparo. */
export async function resendFailed(orgId: string, userId: string, id: string): Promise<Created> {
  const original = await prisma.groupDispatch.findFirst({ where: { id, orgId }, include: { broadcasts: true } });
  if (!original) return refuse(404, "Disparo não encontrado.");
  const again = await prisma.groupDispatch.findFirst({ where: { resendOfId: id, orgId }, select: { id: true } });
  if (again) return refuse(409, "Os grupos que falharam já foram reenviados.");

  const broadcastIds = original.broadcasts.map((b) => b.broadcastId);
  // Só um reenvio por disparo: espera todos os grupos terem resultado.
  if (await prisma.broadcast.count({ where: { id: { in: broadcastIds }, status: "sending" } })) {
    return refuse(409, "Este disparo ainda está saindo. Reenvie quando ele terminar.");
  }
  const failed = await prisma.outboundQueueItem.findMany({
    where: { broadcastId: { in: broadcastIds }, status: "failed" },
    select: { contactId: true },
  });
  if (failed.length === 0) return refuse(409, "Nenhum grupo falhou neste disparo.");
  const groups = await prisma.whatsAppGroup.findMany({ where: { orgId, present: true, jid: { in: failed.map((f) => f.contactId) } }, select: { jid: true, channelId: true } });

  return send(
    orgId,
    userId,
    { id: crypto.randomUUID(), campaignId: original.campaignId, campaignName: original.campaignName, resendOfId: id },
    {
      text: original.text,
      media: original.mediaPath && original.mediaType ? { mediaPath: original.mediaPath, mediaType: original.mediaType, mediaMime: original.mediaMime ?? "", mediaName: original.mediaName } : null,
      forwarded: original.forwarded,
      link: original.linkLabel && original.linkUrl ? { label: original.linkLabel, url: original.linkUrl } : null,
    },
    groups,
    null
  );
}

// --- Leitura ----------------------------------------------------------------

const withBroadcasts = { broadcasts: true, _count: { select: { visitors: true } } } satisfies Prisma.GroupDispatchInclude;
type DispatchRow = Prisma.GroupDispatchGetPayload<{ include: typeof withBroadcasts }>;

interface Counted {
  broadcastId: string;
  sent: number;
  failed: number;
  delivered: number;
  read: number;
}

async function summarize(rows: DispatchRow[]): Promise<Dispatch[]> {
  const ids = rows.flatMap((r) => r.broadcasts.map((b) => b.broadcastId));
  const [broadcasts, counts, resent] = await Promise.all([
    prisma.broadcast.findMany({ where: { id: { in: ids } }, select: { id: true, status: true, totalCount: true } }),
    prisma.$queryRaw<Counted[]>`
      SELECT q."broadcastId",
             count(*) FILTER (WHERE q.status = 'sent')::int AS sent,
             count(*) FILTER (WHERE q.status = 'failed')::int AS failed,
             coalesce(sum(r.delivered), 0)::int AS delivered,
             coalesce(sum(r.read), 0)::int AS read
        FROM "eva_studio_outbound_queue" q
        LEFT JOIN LATERAL (
          SELECT count(*) AS delivered, count("readAt") AS read
            FROM "eva_studio_group_message_receipts" WHERE "queueItemId" = q.id
        ) r ON true
       WHERE q."broadcastId" = ANY(${ids})
       GROUP BY q."broadcastId"`,
    prisma.groupDispatch.findMany({ where: { resendOfId: { in: rows.map((r) => r.id) } }, select: { resendOfId: true } }),
  ]);
  const broadcastOf = new Map(broadcasts.map((b) => [b.id, b]));
  const countOf = new Map(counts.map((c) => [c.broadcastId, c]));
  const resentIds = new Set(resent.map((r) => r.resendOfId));

  return rows.map((r) => {
    const own = r.broadcasts.flatMap((b) => broadcastOf.get(b.broadcastId) ?? []);
    const sum = (field: "sent" | "failed" | "delivered" | "read") => r.broadcasts.reduce((n, b) => n + (countOf.get(b.broadcastId)?.[field] ?? 0), 0);
    return {
      id: r.id,
      campaignId: r.campaignId,
      campaignName: r.campaignName,
      text: r.text,
      media: r.mediaPath && r.mediaType ? { path: r.mediaPath, type: r.mediaType, mime: r.mediaMime ?? "", name: r.mediaName } : null,
      forwarded: r.forwarded,
      link: r.linkLabel && r.linkUrl ? { label: r.linkLabel, url: r.linkUrl } : null,
      status: dispatchStatus(own.map((b) => b.status)),
      at: (r.scheduledAt ?? r.createdAt).toISOString(),
      resent: resentIds.has(r.id),
      targets: own.reduce((n, b) => n + b.totalCount, 0),
      sent: sum("sent"),
      failed: sum("failed"),
      delivered: sum("delivered"),
      read: sum("read"),
      clicks: r.clicks,
      visitors: r._count.visitors,
    };
  });
}

/** Disparos do período (agendados sempre entram) e as leituras por dia. */
export async function listDispatches(orgId: string, days: number, campaignId?: string | null): Promise<DispatchesPayload> {
  const now = Date.now();
  const since = new Date(now - days * 86_400_000);
  const rows = await prisma.groupDispatch.findMany({
    where: { orgId, ...(campaignId ? { campaignId } : {}), OR: [{ createdAt: { gte: since } }, { scheduledAt: { gte: since } }] },
    include: withBroadcasts,
    orderBy: { createdAt: "desc" },
    take: MAX_DISPATCHES,
  });
  const ids = rows.flatMap((r) => r.broadcasts.map((b) => b.broadcastId));
  const [dispatches, reads] = await Promise.all([
    summarize(rows),
    prisma.$queryRaw<{ day: string; reads: number }[]>`
      SELECT to_char(r."readAt" - interval '3 hours', 'YYYY-MM-DD') AS day, count(*)::int AS reads
        FROM "eva_studio_group_message_receipts" r
        JOIN "eva_studio_outbound_queue" q ON q.id = r."queueItemId"
       WHERE q."broadcastId" = ANY(${ids}) AND r."readAt" >= ${since}
       GROUP BY 1`,
  ]);
  return { available: true, days, dispatches, readsPerDay: fillDays(reads, days, now) };
}

/** Situação de cada grupo dos disparos pedidos. */
async function targetsOf(orgId: string, rows: DispatchRow[]): Promise<Map<string, DispatchTarget[]>> {
  const links = rows.flatMap((r) => r.broadcasts);
  const ids = links.map((b) => b.broadcastId);
  const [broadcasts, items, receipts, channels, profiles] = await Promise.all([
    prisma.broadcast.findMany({ where: { id: { in: ids } }, select: { id: true, status: true, manualRecipients: true } }),
    prisma.outboundQueueItem.findMany({ where: { broadcastId: { in: ids } }, select: { id: true, broadcastId: true, contactId: true, status: true, error: true } }),
    prisma.$queryRaw<{ queueItemId: string; delivered: number; read: number }[]>`
      SELECT r."queueItemId", count(*)::int AS delivered, count(r."readAt")::int AS read
        FROM "eva_studio_group_message_receipts" r
        JOIN "eva_studio_outbound_queue" q ON q.id = r."queueItemId"
       WHERE q."broadcastId" = ANY(${ids}) GROUP BY 1`,
    prisma.canal.findMany({ where: { orgId, id: { in: links.map((l) => l.channelId) } }, select: { id: true, rotulo: true } }),
    prisma.channelProfile.findMany({ where: { channelId: { in: links.map((l) => l.channelId) } }, select: { channelId: true, name: true } }),
  ]);
  const jids = [...new Set(broadcasts.flatMap((b) => b.manualRecipients as string[]))];
  const groups = await prisma.whatsAppGroup.findMany({ where: { orgId, jid: { in: jids } }, select: { jid: true, subject: true, participantsCount: true } });

  const groupOf = new Map(groups.map((g) => [g.jid, g]));
  const itemOf = new Map(items.map((i) => [`${i.broadcastId}|${i.contactId}`, i]));
  const receiptOf = new Map(receipts.map((r) => [r.queueItemId, r]));
  const broadcastOf = new Map(broadcasts.map((b) => [b.id, b]));
  const chipName = new Map([...channels.map((c) => [c.id, c.rotulo] as const), ...profiles.filter((p) => p.name).map((p) => [p.channelId, p.name] as const)]);

  return new Map(
    rows.map((r) => [
      r.id,
      r.broadcasts.flatMap(({ broadcastId, channelId }) => {
        const b = broadcastOf.get(broadcastId);
        if (!b) return [];
        return (b.manualRecipients as string[]).map((jid): DispatchTarget => {
          const item = itemOf.get(`${broadcastId}|${jid}`);
          const receipt = item && receiptOf.get(item.id);
          return {
            jid,
            name: groupOf.get(jid)?.subject || "Grupo sem nome",
            members: groupOf.get(jid)?.participantsCount ?? 0,
            chip: chipName.get(channelId) ?? "Chip removido",
            status: targetStatus(b.status, item?.status),
            error: item?.error ?? null,
            delivered: receipt?.delivered ?? 0,
            read: receipt?.read ?? 0,
          };
        });
      }),
    ])
  );
}

export async function getDispatch(orgId: string, id: string): Promise<{ dispatch: Dispatch; targets: DispatchTarget[] } | null> {
  const row = await prisma.groupDispatch.findFirst({ where: { id, orgId }, include: withBroadcasts });
  if (!row) return null;
  const [[dispatch], targets] = await Promise.all([summarize([row]), targetsOf(orgId, [row])]);
  return { dispatch, targets: targets.get(id) ?? [] };
}

/** Uma linha por grupo de cada disparo do período, para o CSV. */
export async function exportRows(orgId: string, days: number, campaignId?: string | null): Promise<unknown[][]> {
  const since = new Date(Date.now() - days * 86_400_000);
  const rows = await prisma.groupDispatch.findMany({
    where: { orgId, ...(campaignId ? { campaignId } : {}), OR: [{ createdAt: { gte: since } }, { scheduledAt: { gte: since } }] },
    include: withBroadcasts,
    orderBy: { createdAt: "desc" },
    take: 1000,
  });
  const targets = await targetsOf(orgId, rows);
  return rows.flatMap((r) =>
    (targets.get(r.id) ?? []).map((t) => [r.campaignName, t.name, t.chip, (r.scheduledAt ?? r.createdAt).toISOString(), r.text || r.mediaName || "", t.status, t.error ?? "", t.members, t.delivered, t.read, r.linkUrl ?? "", r.clicks, r._count.visitors])
  );
}
