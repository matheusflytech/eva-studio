"use client";

import * as React from "react";
import { Ban, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { Notice } from "@/components/ui/notice";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import type { TargetStatus } from "@/lib/group-campaigns/rules";
import type { Dispatch, DispatchTarget } from "@/lib/group-campaigns/types";
import { DispatchBadge, messageOf, num, Panel, pct, plural, request, sendJson, shortDate, titleOf, usePolling } from "./parts";
import { WhatsAppGroupPreview } from "./whatsapp-group-preview";

type Filter = "all" | "scheduled" | "sent" | "failed";
const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "scheduled", label: "Agendados" },
  { value: "sent", label: "Enviados" },
  { value: "failed", label: "Com falha" },
];
const MATCH: Record<Filter, (d: Dispatch) => boolean> = {
  all: () => true,
  scheduled: (d) => d.status === "scheduled",
  sent: (d) => d.sent > 0 || d.status === "sending",
  failed: (d) => d.failed > 0,
};

export function DispatchList({ dispatches, onOpen }: { dispatches: Dispatch[]; onOpen: (id: string) => void }) {
  return (
    <ul>
      {dispatches.map((d) => (
        <li key={d.id} className="border-b border-border-subtle last:border-b-0">
          <button type="button" onClick={() => onOpen(d.id)} className="flex min-h-[68px] w-full items-center gap-4 rounded-2xl px-2 py-3 text-left transition-colors hover:bg-hover">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-body font-medium text-text-primary">{titleOf(d)}</span>
              <span className="block truncate text-small text-text-secondary">{d.campaignName} · {shortDate(d.at)}</span>
            </span>
            <span className="hidden text-right text-small tabular-nums text-text-secondary sm:block">
              {d.sent > 0 ? plural(d.read, "leitura", "leituras") : plural(d.targets, "grupo", "grupos")}
            </span>
            <DispatchBadge dispatch={d} />
          </button>
        </li>
      ))}
    </ul>
  );
}

export function DispatchesTab({ dispatches, onOpen }: { dispatches: Dispatch[]; onOpen: (id: string) => void }) {
  const [filter, setFilter] = React.useState<Filter>("all");
  const list = dispatches.filter(MATCH[filter]).sort((a, b) => (filter === "scheduled" ? a.at.localeCompare(b.at) : b.at.localeCompare(a.at)));
  return (
    <Panel>
      <div className="-mx-1 mb-3 overflow-x-auto px-1 pb-1">
        <SegmentedControl label="Situação" className="h-11" value={filter} onChange={setFilter} options={FILTERS} />
      </div>
      {list.length === 0 ? <p className="py-10 text-center text-body text-text-secondary">Nenhum disparo aqui nos últimos 90 dias.</p> : <DispatchList dispatches={list} onOpen={onOpen} />}
    </Panel>
  );
}

const TARGET_LABEL: Record<Exclude<TargetStatus, "sent" | "failed">, string> = { scheduled: "Agendado", queued: "Na fila", sending: "Enviando", canceled: "Cancelado" };

export function DispatchDrawer({ id, canSend, onClose, onChanged }: { id: string | null; canSend: boolean; onClose: () => void; onChanged: (openId?: string) => void }) {
  const toast = useToast();
  const { data, error, reload } = usePolling<{ dispatch: Dispatch; targets: DispatchTarget[] }>(id ? `/api/group-dispatches/${id}` : null, 5000);
  const [busy, setBusy] = React.useState(false);
  const d = data?.dispatch;
  const first = data?.targets[0];

  async function act(action: "cancel" | "resend") {
    setBusy(true);
    try {
      const r = await request<{ id: string }>(`/api/group-dispatches/${id}`, sendJson("PATCH", { action }));
      toast({ tone: "success", title: action === "cancel" ? "Disparo cancelado" : "Reenviando para os grupos que falharam" });
      onChanged(action === "resend" ? r.id : undefined);
      await reload();
    } catch (e) {
      toast({ tone: "danger", title: messageOf(e) });
    } finally {
      setBusy(false);
    }
  }

  const canCancel = d?.status === "scheduled" || d?.status === "sending";
  const canResend = !!d && !canCancel && d.failed > 0 && !d.resent;
  return (
    <Drawer open={!!id} onOpenChange={(o) => !o && onClose()}>
      {id && (
        <DrawerContent
          title={d ? titleOf(d) : "Disparo"}
          description={d ? `${d.campaignName} · ${shortDate(d.at)}` : undefined}
          footer={
            canSend && canCancel ? (
              <Button variant="secondary" className="h-11 px-5 text-danger" loading={busy} onClick={() => void act("cancel")}><Ban size={16} aria-hidden /> {d.status === "scheduled" ? "Cancelar agendamento" : "Parar envio"}</Button>
            ) : canSend && canResend ? (
              <Button className="h-11 px-5" loading={busy} onClick={() => void act("resend")}><RotateCcw size={16} aria-hidden /> Reenviar para {plural(d.failed, "grupo", "grupos")}</Button>
            ) : undefined
          }
        >
          {error && <Notice tone="danger">{error}</Notice>}
          {!d && !error && <Skeleton className="h-40 w-full rounded-[20px]" />}
          {d && data && (
            <div className="flex flex-col gap-6">
              <div className="flex items-center gap-3"><DispatchBadge dispatch={d} />{d.resent && <span className="text-small text-text-secondary">As falhas já foram reenviadas.</span>}</div>
              {d.sent > 0 && (
                <dl className="grid grid-cols-3 gap-3">
                  {[["Receberam", num(d.delivered)], ["Leram", `${num(d.read)} (${pct(d.read, d.delivered)})`], ["Clicaram", d.link ? num(d.visitors) : "Sem link"]].map(([k, v]) => (
                    <div key={k} className="rounded-2xl bg-raised p-3 sm:p-4"><dt className="text-small text-text-secondary">{k}</dt><dd className="mt-1 text-body-lg font-semibold tabular-nums text-text-primary">{v}</dd></div>
                  ))}
                </dl>
              )}
              <div>
                <h3 className="mb-1 text-body font-semibold text-text-primary">Grupos</h3>
                <ul className="divide-y divide-border-subtle">
                  {data.targets.map((t) => (
                    <li key={t.jid} className="flex items-center gap-3 py-3 text-body">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-text-primary">{t.name}</span>
                        <span className="block truncate text-small text-text-secondary">pelo chip {t.chip}</span>
                      </span>
                      <span className={cn("max-w-[50%] text-right text-small tabular-nums", t.status === "failed" ? "text-danger" : "text-text-secondary")}>
                        {t.status === "failed" ? (t.error ?? "Não chegou") : t.status === "sent" ? `${num(t.read)} de ${num(t.members)} leram` : TARGET_LABEL[t.status]}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
              <WhatsAppGroupPreview message={d} groupName={first?.name ?? "Grupo"} members={first?.members ?? 0} time={shortDate(d.at).slice(-5)} />
            </div>
          )}
        </DrawerContent>
      )}
    </Drawer>
  );
}
