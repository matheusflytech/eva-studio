"use client";

import * as React from "react";
import Link from "@/components/contrato/link";
import { Plus, Search, Trash2, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Drawer, DrawerContent } from "@/components/ui/drawer";
import { EmptyState } from "@/components/ui/empty-state";
import { IconButton } from "@/components/ui/icon-button";
import { Input, Label } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { useToast } from "@/components/ui/toast";
import { planDispatch } from "@/lib/group-campaigns/rules";
import type { Campaign, CampaignsPayload, Dispatch } from "@/lib/group-campaigns/types";
import { ChipPhoto } from "./chip-photo";
import { messageOf, num, Panel, pct, plural, request, sendJson } from "./parts";

export function CampaignsTab({ data, dispatches, canSend, onSend, onChanged }: { data: CampaignsPayload; dispatches: Dispatch[]; canSend: boolean; onSend: (campaignId: string) => void; onChanged: () => Promise<void> }) {
  const [editing, setEditing] = React.useState<Campaign | null>(null);
  const online = new Set(data.chips.filter((c) => c.connected).map((c) => c.channelId));
  const groupOf = new Map(data.groups.map((g) => [g.id, g]));

  if (data.groups.length === 0) {
    return (
      <EmptyState
        icon={<Users />}
        title="Nenhum grupo ainda"
        description="Conecte um chip pelo QR code. Os grupos dele aparecem aqui em alguns segundos."
        action={<Link href="/chips" className={buttonVariants({})}>Ir para Chips</Link>}
      />
    );
  }
  return (
    <>
      <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {data.campaigns.map((c) => {
          const groups = planDispatch(c.groupIds.flatMap((id) => groupOf.get(id) ?? []), online);
          const chips = new Set(groups.map((g) => g.channelId)).size;
          const own = dispatches.filter((d) => d.campaignId === c.id);
          const delivered = own.reduce((n, d) => n + d.delivered, 0);
          return (
            <li key={c.id}>
              <Panel className="flex h-full flex-col gap-4">
                <div>
                  <h2 className="break-words text-title-sm font-semibold text-text-primary">{c.name}</h2>
                  <p className="mt-1 text-small text-text-secondary">
                    {plural(groups.length, "grupo", "grupos")} em {plural(chips, "chip", "chips")}, {plural(groups.reduce((n, g) => n + g.members, 0), "pessoa", "pessoas")}
                  </p>
                </div>
                <p className="line-clamp-2 text-small text-text-secondary">{groups.map((g) => g.name).join(", ")}</p>
                <p className="mt-auto border-t border-border-subtle pt-4 text-small tabular-nums text-text-secondary">
                  {delivered > 0 ? `${pct(own.reduce((n, d) => n + d.read, 0), delivered)} de leitura · ${plural(own.reduce((n, d) => n + d.clicks, 0), "clique", "cliques")}` : "Ainda sem envios"}
                </p>
                {canSend && (
                  <div className="flex gap-2">
                    <Button className="h-11 flex-1" disabled={groups.length === 0} onClick={() => onSend(c.id)}>Disparar</Button>
                    <Button variant="secondary" className="h-11 flex-1" onClick={() => setEditing(c)}>Editar</Button>
                  </div>
                )}
              </Panel>
            </li>
          );
        })}
        {canSend && (
          <li>
            <button type="button" onClick={() => setEditing({ id: "", name: "", groupIds: [] })} className="flex h-full min-h-[200px] w-full flex-col items-center justify-center gap-3 rounded-[24px] border border-dashed border-border-strong text-body font-medium text-text-secondary transition-colors hover:bg-hover hover:text-text-primary">
              <Plus size={22} aria-hidden /> Nova campanha
            </button>
          </li>
        )}
      </ul>
      <Drawer open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        {editing && (
          <CampaignEditor
            key={editing.id}
            data={data}
            campaign={editing}
            onDone={async () => {
              await onChanged();
              setEditing(null);
            }}
          />
        )}
      </Drawer>
    </>
  );
}

function CampaignEditor({ data, campaign, onDone }: { data: CampaignsPayload; campaign: Campaign; onDone: () => Promise<void> }) {
  const toast = useToast();
  const [name, setName] = React.useState(campaign.name);
  const [ids, setIds] = React.useState(() => new Set(campaign.groupIds));
  const [search, setSearch] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const term = search.trim().toLocaleLowerCase("pt-BR");

  function toggle(groupIds: string[], on: boolean) {
    const next = new Set(ids);
    for (const id of groupIds) if (on) next.add(id); else next.delete(id);
    setIds(next);
  }

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    try {
      await action();
      toast({ tone: "success", title: done });
      await onDone();
    } catch (e) {
      setError(messageOf(e));
      setBusy(false);
    }
  }

  const save = () => run(() => request(campaign.id ? `/api/group-campaigns/${campaign.id}` : "/api/group-campaigns", sendJson(campaign.id ? "PATCH" : "POST", { name, groupIds: [...ids] })), "Campanha salva");
  const remove = () => {
    if (window.confirm(`Apagar a campanha "${campaign.name}"? O histórico de disparos continua.`)) void run(() => request(`/api/group-campaigns/${campaign.id}`, { method: "DELETE" }), "Campanha apagada");
  };

  return (
    <DrawerContent
      title={campaign.id ? "Editar campanha" : "Nova campanha"}
      description="Junte grupos de um ou mais chips e dispare para todos de uma vez."
      footer={
        <div className="flex w-full items-center gap-2">
          {campaign.id && <IconButton aria-label="Apagar campanha" className="text-danger" disabled={busy} onClick={remove}><Trash2 /></IconButton>}
          <Button className="ml-auto h-11 px-5" loading={busy} disabled={!name.trim() || ids.size === 0} onClick={() => void save()}>Salvar com {plural(ids.size, "grupo", "grupos")}</Button>
        </div>
      }
    >
      <div className="flex flex-col gap-6">
        {error && <Notice tone="danger">{error}</Notice>}
        <div><Label htmlFor="c-name">Nome</Label><Input id="c-name" className="h-11" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Lançamento de março" /></div>
        {data.groups.length > 10 && (
          <div className="relative">
            <Search size={16} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary" />
            <Input aria-label="Buscar grupo" className="h-11 pl-9" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar grupo" />
          </div>
        )}
        {data.chips.map((chip) => {
          const groups = data.groups.filter((g) => g.channelId === chip.channelId && g.name.toLocaleLowerCase("pt-BR").includes(term));
          if (groups.length === 0) return null;
          const all = groups.every((g) => ids.has(g.id));
          return (
            <fieldset key={chip.channelId}>
              <legend className="mb-1 flex w-full items-center gap-2 text-body font-semibold text-text-primary">
                <ChipPhoto photo={chip.photo} size={28} />
                <span className="min-w-0 flex-1 truncate">{chip.label}</span>
                {!chip.connected && <Badge variant="danger">Desconectado</Badge>}
                <button type="button" className="min-h-11 px-1 text-small font-medium text-accent-fg" onClick={() => toggle(groups.map((g) => g.id), !all)}>{all ? "Tirar todos" : "Marcar todos"}</button>
              </legend>
              {groups.map((g) => (
                <label key={g.id} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-2 text-body text-text-primary hover:bg-hover">
                  <Checkbox checked={ids.has(g.id)} onCheckedChange={(on) => toggle([g.id], on === true)} />
                  <span className="min-w-0 flex-1 truncate">{g.name}</span>
                  <span className="text-small tabular-nums text-text-secondary">{num(g.members)}</span>
                </label>
              ))}
            </fieldset>
          );
        })}
      </div>
    </DrawerContent>
  );
}
