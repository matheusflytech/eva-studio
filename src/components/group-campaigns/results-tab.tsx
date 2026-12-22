"use client";

import * as React from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import type { Campaign, Dispatch, DispatchesPayload } from "@/lib/group-campaigns/types";
import { cn } from "@/lib/utils";
import { messageOf, num, Panel, pct, plural, shortDate, titleOf, usePolling } from "./parts";

const sum = (list: Dispatch[], field: "sent" | "failed" | "delivered" | "read" | "clicks" | "visitors") => list.reduce((n, d) => n + d[field], 0);

export function ResultsTab({ campaigns, onOpen }: { campaigns: Campaign[]; onOpen: (id: string) => void }) {
  const toast = useToast();
  const [days, setDays] = React.useState("7");
  const [campaign, setCampaign] = React.useState("");
  const [exporting, setExporting] = React.useState(false);
  const url = `/api/group-dispatches?days=${days}&campaign=${campaign}`;
  const { data, error } = usePolling<DispatchesPayload>(url, 20000);
  const sent = data?.dispatches.filter((d) => d.sent + d.failed > 0) ?? [];
  const max = Math.max(1, ...(data?.readsPerDay.map((d) => d.reads) ?? []));

  async function download() {
    setExporting(true);
    try {
      const r = await fetch(`${url}&format=csv`);
      if (!r.ok) throw new Error("Não consegui gerar o arquivo. Tente de novo.");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(await r.blob());
      a.download = `campanhas-${days}-dias.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (e) {
      toast({ tone: "danger", title: messageOf(e) });
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="flex flex-col gap-5 lg:gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedControl label="Período" className="h-11" value={days} onChange={setDays} options={[{ value: "7", label: "7 dias" }, { value: "30", label: "30 dias" }, { value: "90", label: "90 dias" }]} />
        <div className="w-full sm:w-[240px]">
          <Select aria-label="Campanha" className="h-11" value={campaign} onChange={(e) => setCampaign(e.target.value)}>
            <option value="">Todas as campanhas</option>
            {campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </div>
        <Button variant="secondary" className="h-11 px-4 sm:ml-auto" loading={exporting} disabled={sent.length === 0} onClick={() => void download()}><Download size={16} aria-hidden /> Exportar CSV</Button>
      </div>
      {error && <Notice tone="danger">{error}</Notice>}
      {!data && !error && <Skeleton className="h-64 w-full rounded-[24px]" />}
      {data && sent.length === 0 && <Panel><p className="py-10 text-center text-body text-text-secondary">Nenhum envio neste período.</p></Panel>}
      {data && sent.length > 0 && (
        <>
          <Panel>
            <dl className="grid grid-cols-2 gap-6 lg:grid-cols-4">
              {[
                ["Envios em grupos", num(sum(sent, "sent")), sum(sent, "failed") ? plural(sum(sent, "failed"), "falhou", "falharam") : "Nenhuma falha"],
                ["Mensagens recebidas", num(sum(sent, "delivered")), "Uma por pessoa em cada envio"],
                ["Leituras", num(sum(sent, "read")), `${pct(sum(sent, "read"), sum(sent, "delivered"))} de quem recebeu`],
                ["Cliques", num(sum(sent, "clicks")), plural(sum(sent, "visitors"), "aparelho diferente", "aparelhos diferentes")],
              ].map(([k, v, note]) => (
                <div key={k}><dt className="text-small text-text-secondary">{k}</dt><dd className="mt-1 font-display text-[34px] font-semibold leading-none tracking-tight text-text-primary">{v}</dd><dd className="mt-2 text-small text-text-secondary">{note}</dd></div>
              ))}
            </dl>
          </Panel>
          <Panel aria-labelledby="r-days">
            <h2 id="r-days" className="text-body-lg font-semibold text-text-primary">Leituras por dia</h2>
            <ul className={cn("mt-6 flex h-[220px] items-stretch", data.days > 30 ? "gap-px" : "gap-1 sm:gap-3")}>
              {data.readsPerDay.map((d, i, all) => {
                const label = `${d.day.slice(8)}/${d.day.slice(5, 7)}`;
                // Período longo: rótulo só em alguns dias, contando de hoje para trás.
                const step = Math.ceil(all.length / 7);
                return (
                  <li key={d.day} tabIndex={0} aria-label={`${label}: ${plural(d.reads, "leitura", "leituras")}`} className="group/bar relative flex min-w-0 flex-1 flex-col items-center rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring">
                    <span className={cn("pointer-events-none absolute -top-5 z-10 whitespace-nowrap rounded-lg bg-inverse px-2 py-1 text-small tabular-nums text-inverse-fg opacity-0 group-hover/bar:opacity-100 group-focus/bar:opacity-100", i < 3 && "left-0", i > all.length - 4 && "right-0")}>{label}: {num(d.reads)}</span>
                    <span className="flex w-full flex-1 items-end justify-center border-b border-border-default"><i className="w-full max-w-6 rounded-t-[4px] bg-[#4f9cf3] group-hover/bar:brightness-125" style={{ height: d.reads ? `${Math.max(2, (d.reads / max) * 90)}%` : 0 }} /></span>
                    <span className="mt-2 h-5 whitespace-nowrap text-caption tabular-nums text-text-secondary">{(all.length - 1 - i) % step === 0 ? label : ""}</span>
                  </li>
                );
              })}
            </ul>
          </Panel>
          <Panel aria-labelledby="r-msgs">
            <h2 id="r-msgs" className="mb-3 text-body-lg font-semibold text-text-primary">Por disparo</h2>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] text-body">
                <thead><tr className="text-left text-small text-text-secondary"><th className="pb-2 font-normal">Mensagem</th><th className="pb-2 text-right font-normal">Receberam</th><th className="pb-2 text-right font-normal">Leram</th><th className="pb-2 text-right font-normal">Cliques</th></tr></thead>
                <tbody>
                  {sent.map((d) => (
                    <tr key={d.id} className="border-t border-border-subtle">
                      <td className="max-w-[320px] py-3 pr-4">
                        <button type="button" onClick={() => onOpen(d.id)} className="block max-w-full truncate text-left text-text-primary hover:underline">{titleOf(d)}</button>
                        <span className="text-small text-text-secondary">{d.campaignName} · {shortDate(d.at)}</span>
                      </td>
                      <td className="py-3 text-right tabular-nums text-text-primary">{num(d.delivered)}</td>
                      <td className="py-3 text-right tabular-nums text-text-primary">{pct(d.read, d.delivered)}</td>
                      <td className="py-3 text-right tabular-nums text-text-primary">{d.link ? num(d.clicks) : <span className="text-text-secondary">sem link</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
          <p className="text-small text-text-secondary">Recebidas e leituras vêm dos avisos do WhatsApp para cada participante. Quem saiu do grupo ou está sem internet não entra na conta.</p>
        </>
      )}
    </div>
  );
}
