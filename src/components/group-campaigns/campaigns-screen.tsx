"use client";

import * as React from "react";
import { ArrowLeft, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Notice } from "@/components/ui/notice";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/lib/auth/auth-context";
import { useRouter, useSearchParams } from "@/lib/contrato/navegacao";
import type { CampaignsPayload, DispatchesPayload } from "@/lib/group-campaigns/types";
import { CampaignsTab } from "./campaigns-tab";
import { Composer } from "./composer";
import { DispatchDrawer, DispatchesTab } from "./dispatches";
import { usePolling } from "./parts";
import { ResultsTab } from "./results-tab";

type Tab = "campaigns" | "dispatches" | "results";
const TABS: { value: Tab; label: string }[] = [
  { value: "campaigns", label: "Campanhas" },
  { value: "dispatches", label: "Disparos" },
  { value: "results", label: "Resultados" },
];

/** Campanhas de grupos. A tela inteira mora na URL (?tab, ?new, ?dispatch): o voltar do celular funciona. */
export function CampaignsScreen() {
  const { session } = useAuth();
  const router = useRouter();
  const params = useSearchParams();
  const tab = TABS.find((t) => t.value === params.get("tab"))?.value ?? "campaigns";
  const composing = params.get("new") === "1";
  const canSend = !!session?.superadmin || !!session?.permissoes?.includes("disparos:enviar");

  const campaigns = usePolling<CampaignsPayload>("/api/group-campaigns", 30000);
  const [sending, setSending] = React.useState(false);
  const dispatches = usePolling<DispatchesPayload>("/api/group-dispatches?days=90", sending ? 5000 : 20000);
  const isSending = !!dispatches.data?.dispatches.some((d) => d.status === "sending");
  if (isSending !== sending) setSending(isSending);

  const open = (query: Record<string, string>) => router.push(`/campaigns?${new URLSearchParams(query)}`);
  const refresh = async () => void (await Promise.all([campaigns.reload(), dispatches.reload()]));
  const data = campaigns.data;
  const ready = data?.available;

  return (
    <div className="flex w-full flex-col gap-5 px-4 pb-10 pt-4 sm:px-6 lg:gap-6 lg:px-8 lg:pt-6">
      <header className="flex items-center gap-3">
        {composing && <IconButton aria-label="Voltar" onClick={() => open({ tab: "campaigns" })}><ArrowLeft /></IconButton>}
        <h1 className="min-w-0 flex-1 font-display text-[28px] font-semibold leading-tight tracking-tight text-text-primary sm:text-[32px]">{composing ? "Novo disparo" : "Campanhas"}</h1>
        {!composing && canSend && ready && data.campaigns.length > 0 && (
          <Button className="h-11 px-5" onClick={() => open({ new: "1" })}><Plus size={16} aria-hidden /> Novo disparo</Button>
        )}
      </header>

      {campaigns.error && <Notice tone="danger">{campaigns.error}</Notice>}
      {data && !ready && <Notice tone="warning">As campanhas de grupos ainda não foram ativadas no banco deste ambiente. Peça para rodar o SQL 2026-12-22-group-campaigns.sql e reiniciar o worker.</Notice>}
      {!data && !campaigns.error && <Skeleton className="h-64 w-full rounded-[24px]" />}

      {ready && composing && !canSend && <Notice tone="warning">Seu papel neste ambiente não permite disparar.</Notice>}
      {ready && composing && canSend && (
        <Composer
          data={data}
          initialCampaign={params.get("campaign")}
          onSent={(id) => {
            void refresh();
            router.replace(`/campaigns?${new URLSearchParams({ tab: "dispatches", dispatch: id })}`);
          }}
          onCreateCampaign={() => open({ tab: "campaigns" })}
        />
      )}
      {ready && !composing && (
        <>
          <SegmentedControl label="Ver" className="h-11 self-start" value={tab} onChange={(t) => open({ tab: t })} options={TABS} />
          {tab === "campaigns" && <CampaignsTab data={data} dispatches={dispatches.data?.dispatches ?? []} canSend={canSend} onSend={(campaign) => open({ new: "1", campaign })} onChanged={refresh} />}
          {tab !== "campaigns" && dispatches.error && <Notice tone="danger">{dispatches.error}</Notice>}
          {tab === "dispatches" && (dispatches.data ? <DispatchesTab dispatches={dispatches.data.dispatches} onOpen={(dispatch) => open({ tab, dispatch })} /> : !dispatches.error && <Skeleton className="h-64 w-full rounded-[24px]" />)}
          {tab === "results" && <ResultsTab campaigns={data.campaigns} onOpen={(dispatch) => open({ tab, dispatch })} />}
          <DispatchDrawer
            id={params.get("dispatch")}
            canSend={canSend}
            onClose={() => open({ tab })}
            onChanged={(dispatch) => {
              void dispatches.reload();
              if (dispatch) open({ tab, dispatch });
            }}
          />
        </>
      )}
    </div>
  );
}
