"use client";

import * as React from "react";
import { CalendarClock, Image as ImageIcon, Mic, Send, Video, X } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { IconButton } from "@/components/ui/icon-button";
import { Input, Label, Textarea } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { CampoDataSP } from "@/components/whatsapp/campo-data-sp";
import { subirArquivo, type ArquivoEnviado } from "@/lib/disparos/subir-arquivo";
import { deSaoPaulo, formatarSaoPaulo } from "@/lib/fuso-sp";
import { planDispatch, validUrl } from "@/lib/group-campaigns/rules";
import type { CampaignsPayload } from "@/lib/group-campaigns/types";
import { cn } from "@/lib/utils";
import { messageOf, Panel, plural, request, sendJson } from "./parts";
import { WhatsAppGroupPreview } from "./whatsapp-group-preview";

const MAX_BYTES = 16 * 1024 * 1024;
const MEDIA = [
  { type: "image", label: "Imagem", icon: <ImageIcon size={16} aria-hidden /> },
  { type: "video", label: "Vídeo", icon: <Video size={16} aria-hidden /> },
  { type: "audio", label: "Áudio", icon: <Mic size={16} aria-hidden /> },
];

export function Composer({ data, initialCampaign, onSent, onCreateCampaign }: { data: CampaignsPayload; initialCampaign: string | null; onSent: (dispatchId: string) => void; onCreateCampaign: () => void }) {
  // Um id por formulário: o segundo clique (ou a rede repetindo) não dispara de novo.
  const [id] = React.useState(() => crypto.randomUUID());
  const [campaignId, setCampaignId] = React.useState(initialCampaign ?? data.campaigns[0]?.id ?? "");
  const [text, setText] = React.useState("");
  const [media, setMedia] = React.useState<ArquivoEnviado | null>(null);
  const [uploading, setUploading] = React.useState(false);
  const [forwarded, setForwarded] = React.useState(false);
  const [withLink, setWithLink] = React.useState(false);
  const [label, setLabel] = React.useState("");
  const [url, setUrl] = React.useState("");
  const [when, setWhen] = React.useState<"now" | "later">("now");
  const [at, setAt] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);

  const campaign = data.campaigns.find((c) => c.id === campaignId);
  const online = new Set(data.chips.filter((c) => c.connected).map((c) => c.channelId));
  const groups = planDispatch(data.groups.filter((g) => campaign?.groupIds.includes(g.id)), online);
  const offline = groups.filter((g) => !online.has(g.channelId));
  const people = groups.reduce((n, g) => n + g.members, 0);
  const link = withLink ? { label: label.trim(), url: url.trim() } : null;
  const date = at ? deSaoPaulo(at) : null;

  async function attach(file: File) {
    if (!MEDIA.some((m) => file.type.startsWith(`${m.type}/`))) return setError("Use uma imagem, um vídeo ou um áudio.");
    if (file.size > MAX_BYTES) return setError("O arquivo passa de 16 MB, o limite do WhatsApp por aqui.");
    setError(null);
    setUploading(true);
    try {
      setMedia(await subirArquivo(file));
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setUploading(false);
    }
  }

  async function submit() {
    if (!campaign || groups.length === 0) return setError("Escolha uma campanha que tenha grupos.");
    if (!text.trim() && !media && !link) return setError("Escreva a mensagem ou anexe um arquivo.");
    if (link && !link.label) return setError("Dê um texto para o link.");
    if (link && !validUrl(link.url)) return setError("Informe o endereço completo do link, começando com https://.");
    if (when === "later" && (!date || date.getTime() <= Date.now())) return setError("Escolha um dia e horário no futuro.");
    setError(null);
    setSubmitting(true);
    try {
      const r = await request<{ id: string }>("/api/group-dispatches", sendJson("POST", { id, campaignId, text, media, forwarded, link, scheduledAt: when === "later" ? date!.toISOString() : null }));
      onSent(r.id);
    } catch (e) {
      setError(messageOf(e));
      setSubmitting(false);
    }
  }

  if (data.campaigns.length === 0) {
    return (
      <EmptyState title="Crie uma campanha primeiro" description="A campanha diz quais grupos recebem a mensagem." action={<Button className="h-11" onClick={onCreateCampaign}>Criar campanha</Button>} />
    );
  }

  return (
    <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_380px] lg:gap-6">
      <Panel className="flex flex-col gap-6">
        <div>
          <Label htmlFor="p-campaign">Campanha</Label>
          <Select id="p-campaign" className="h-11" value={campaignId} onChange={(e) => setCampaignId(e.target.value)}>
            {data.campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
          <p className="mt-2 text-small text-text-secondary">
            {plural(groups.length, "grupo", "grupos")}, {plural(people, "pessoa", "pessoas")}. Os grupos recebem um por vez, com pausa entre eles, para proteger o chip.
          </p>
          {offline.length > 0 && (
            <p className="mt-2 rounded-2xl bg-warning-subtle px-4 py-3 text-small text-warning">
              Chip desconectado em {offline.map((g) => g.name).join(", ")}. {when === "later" ? "Reconecte antes do horário." : "Estes grupos não recebem agora."}
            </p>
          )}
        </div>

        <div>
          <Label htmlFor="p-text">Mensagem</Label>
          <Textarea id="p-text" rows={6} className="text-body" maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} placeholder="Escreva para o grupo. Use *asteriscos* para negrito." />
          {media ? (
            <div className="mt-3 flex items-center gap-3 rounded-2xl bg-raised py-2 pl-4 pr-2 text-small text-text-primary">
              {MEDIA.find((m) => m.type === media.type)?.icon}
              <span className="min-w-0 flex-1 truncate">{media.name}</span>
              <IconButton aria-label="Tirar arquivo" onClick={() => setMedia(null)}><X /></IconButton>
            </div>
          ) : (
            <div className="mt-3 flex flex-wrap gap-2">
              {MEDIA.map((m) => (
                // Rótulo com o campo dentro: abre a janela de arquivos com o tipo certo, no teclado também.
                <label key={m.type} aria-disabled={uploading} className={cn(buttonVariants({ variant: "secondary" }), "h-11 cursor-pointer px-4 focus-within:outline focus-within:outline-2 focus-within:outline-focus-ring", uploading && "pointer-events-none opacity-50")}>
                  <input
                    type="file"
                    accept={`${m.type}/*`}
                    className="sr-only"
                    disabled={uploading}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (file) void attach(file);
                    }}
                  />
                  {m.icon} {m.label}
                </label>
              ))}
              {uploading && <span role="status" className="self-center text-small text-text-secondary">Enviando arquivo…</span>}
            </div>
          )}
        </div>

        <div className="border-t border-border-subtle pt-5">
          <Label className="mb-2">{media?.type === "audio" ? "Como o áudio aparece" : "Como a mensagem aparece"}</Label>
          <SegmentedControl
            label="Como aparece no grupo"
            className="h-11"
            value={forwarded ? "forwarded" : "direct"}
            onChange={(v) => setForwarded(v === "forwarded")}
            options={[
              { value: "direct", label: media?.type === "audio" ? "Gravado na hora" : "Escrita na hora" },
              { value: "forwarded", label: media?.type === "audio" ? "Encaminhado" : "Encaminhada" },
            ]}
          />
        </div>

        <div className="border-t border-border-subtle pt-5">
          <div className="flex items-center gap-3">
            <label htmlFor="p-link" className="min-w-0 flex-1">
              <span className="block text-body font-medium text-text-primary">Link com contagem de cliques</span>
              <span className="block text-small text-text-secondary">Faz o papel do botão: em grupos, o WhatsApp não garante botões de verdade.</span>
            </label>
            <Switch id="p-link" checked={withLink} onCheckedChange={setWithLink} />
          </div>
          {withLink && (
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <div><Label htmlFor="p-label">Texto</Label><Input id="p-label" className="h-11" maxLength={60} placeholder="Ex.: Garantir minha vaga" value={label} onChange={(e) => setLabel(e.target.value)} /></div>
              <div><Label htmlFor="p-url">Endereço</Label><Input id="p-url" className="h-11" inputMode="url" placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} /></div>
            </div>
          )}
        </div>

        <div className="border-t border-border-subtle pt-5">
          <Label className="mb-2">Quando enviar</Label>
          <SegmentedControl label="Quando enviar" className="h-11" value={when} onChange={setWhen} options={[{ value: "now", label: "Agora" }, { value: "later", label: "Agendar" }]} />
          {when === "later" && <div className="mt-4 max-w-sm"><CampoDataSP id="p-at" valor={at} onChange={setAt} /></div>}
        </div>

        {error && <p role="alert" className="rounded-2xl bg-danger-subtle px-4 py-3 text-small text-danger">{error}</p>}
        <Button type="button" className="h-12 text-body" loading={submitting} disabled={uploading} onClick={() => void submit()}>
          {when === "later" ? <CalendarClock size={18} aria-hidden /> : <Send size={18} aria-hidden />}
          {when === "later" ? "Agendar disparo" : `Disparar para ${plural(groups.length, "grupo", "grupos")}`}
        </Button>
      </Panel>

      <div className="lg:sticky lg:top-4">
        <WhatsAppGroupPreview
          message={{ text, media, forwarded, link }}
          groupName={groups[0]?.name ?? "Grupo"}
          members={groups[0]?.members ?? 0}
          time={(when === "later" && date ? formatarSaoPaulo(date) : formatarSaoPaulo(new Date())).slice(-5)}
        />
      </div>
    </div>
  );
}
