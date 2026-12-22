import * as React from "react";
import { Badge } from "@/components/ui/badge";
import { formatarSaoPaulo } from "@/lib/fuso-sp";
import { cn } from "@/lib/utils";
import type { Dispatch } from "@/lib/group-campaigns/types";

export const num = (n: number) => n.toLocaleString("pt-BR");
export const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : "0%");
export const plural = (n: number, one: string, many: string) => `${num(n)} ${n === 1 ? one : many}`;
/** "22/12 às 19:00": sem o ano, que nas listas só ocupa espaço. */
export const shortDate = (iso: string) => formatarSaoPaulo(iso).replace(/\/\d{4}/, "");
export const titleOf = (d: Pick<Dispatch, "text" | "media" | "link">) => d.text.replace(/\*/g, "").split("\n")[0] || d.media?.name || d.link?.label || "Mensagem";

export async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, { cache: "no-store", ...init });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error ?? "Algo deu errado. Tente de novo.");
  return body as T;
}

export const sendJson = (method: string, body: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
export const messageOf = (e: unknown) => (e instanceof Error ? e.message : "Algo deu errado. Tente de novo.");

/** Busca ao abrir e de novo a cada `everyMs` enquanto a aba está visível. */
export function usePolling<T>(url: string | null, everyMs: number): { data: T | null; error: string | null; reload: () => Promise<void> } {
  const [state, setState] = React.useState<{ url: string; data: T } | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const current = React.useRef(url);
  const reload = React.useCallback(async () => {
    if (!url) return;
    try {
      const data = await request<T>(url);
      // Trocou de filtro no meio: a resposta velha não entra por cima da nova.
      if (current.current !== url) return;
      setState({ url, data });
      setError(null);
    } catch (e) {
      if (current.current === url) setError(messageOf(e));
    }
  }, [url]);
  React.useEffect(() => {
    current.current = url;
    const first = setTimeout(() => void reload(), 0);
    const t = setInterval(() => document.visibilityState === "visible" && void reload(), everyMs);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [url, everyMs, reload]);
  return { data: state && state.url === url ? state.data : null, error, reload };
}

export function Panel({ className, ...props }: React.HTMLAttributes<HTMLElement>) {
  return <section className={cn("rounded-[24px] border border-border-subtle bg-panel p-5 lg:p-6", className)} {...props} />;
}

export function DispatchBadge({ dispatch: d }: { dispatch: Dispatch }) {
  if (d.status === "scheduled") return <Badge variant="warning">Agendado</Badge>;
  if (d.status === "sending") return <Badge variant="info">{num(d.sent + d.failed)} de {num(d.targets)}</Badge>;
  if (d.status === "canceled") return <Badge variant="neutral">Cancelado</Badge>;
  if (d.failed > 0) return <Badge variant="danger">{d.sent === 0 ? "Não enviado" : plural(d.failed, "falha", "falhas")}</Badge>;
  return <Badge variant="success">Enviado</Badge>;
}
