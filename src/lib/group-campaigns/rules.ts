// Regras das campanhas de grupos sem servidor: a tela, as rotas e os testes usam.

export type DispatchStatus = "scheduled" | "sending" | "done" | "canceled";
export type TargetStatus = "scheduled" | "queued" | "sending" | "sent" | "failed" | "canceled";

export interface PlannableGroup {
  jid: string;
  channelId: string;
}

/**
 * Qual chip manda para qual grupo. O mesmo grupo pode aparecer em dois chips
 * (os dois participam dele): recebe uma vez só, de preferência por um chip
 * conectado.
 */
export function planDispatch<T extends PlannableGroup>(groups: T[], online: Set<string>): T[] {
  const chosen = new Map<string, T>();
  for (const g of groups) {
    const current = chosen.get(g.jid);
    if (!current || (!online.has(current.channelId) && online.has(g.channelId))) chosen.set(g.jid, g);
  }
  return [...chosen.values()];
}

/** Situação da mensagem a partir dos disparos dos chips. */
export function dispatchStatus(broadcasts: string[]): DispatchStatus {
  if (broadcasts.includes("sending")) return "sending";
  if (broadcasts.includes("scheduled")) return "scheduled";
  if (broadcasts.includes("canceled")) return "canceled";
  return "done";
}

/** Situação de um grupo: a do item na fila ou, antes de entrar nela, a do disparo. */
export function targetStatus(broadcast: string, item?: string): TargetStatus {
  if (item === "sent" || item === "failed" || item === "sending") return item;
  if (broadcast === "canceled") return "canceled";
  return broadcast === "scheduled" ? "scheduled" : "queued";
}

/** Só http(s) com domínio: é para onde o link curto manda quem clicou. */
export function validUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return (u.protocol === "https:" || u.protocol === "http:") && u.hostname.includes(".") && !u.username && !u.password;
  } catch {
    return false;
  }
}

/** Texto que chega no grupo: a mensagem e, embaixo, o rótulo com o link curto. */
export function messageWithLink(text: string, link: { label: string; url: string } | null): string {
  if (!link) return text;
  return [text, `*${link.label}*\n${link.url}`].filter(Boolean).join("\n\n");
}

/** Robôs que abrem o link para montar a prévia: não contam como clique. */
export function isPreviewBot(userAgent: string | null): boolean {
  return !userAgent || /whatsapp|bot\b|crawl|spider|facebookexternalhit|preview|curl|axios|node|undici|python/i.test(userAgent);
}

/** Últimos `days` dias (Brasília), do mais antigo para hoje, com zero onde não houve leitura. */
export function fillDays(rows: { day: string; reads: number }[], days: number, now: number): { day: string; reads: number }[] {
  const byDay = new Map(rows.map((r) => [r.day, r.reads]));
  return Array.from({ length: days }, (_, i) => {
    const day = new Date(now - 3 * 3600_000 - (days - 1 - i) * 86_400_000).toISOString().slice(0, 10);
    return { day, reads: byDay.get(day) ?? 0 };
  });
}
