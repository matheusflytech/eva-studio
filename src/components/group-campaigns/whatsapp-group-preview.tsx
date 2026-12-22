import { Forward, Users } from "lucide-react";
import type { Dispatch } from "@/lib/group-campaigns/types";

// Prévia no jeito do WhatsApp. As cores são do WhatsApp, não do tema.

export type PreviewMessage = Pick<Dispatch, "text" | "forwarded" | "link"> & { media: { path: string; type: string; name: string | null } | null };
type Media = NonNullable<PreviewMessage["media"]>;
const mediaUrl = (media: Media) => `/api/media?path=${encodeURIComponent(media.path)}`;

function bold(text: string) {
  return text.split(/(\*[^*\n]+\*)/g).map((p, i) => (/^\*[^*]+\*$/.test(p) ? <strong key={i}>{p.slice(1, -1)}</strong> : p));
}

function MediaContent({ media }: { media: Media }) {
  const name = media.name ?? "Arquivo";
  if (media.type === "audio") return <audio controls aria-label={name} src={mediaUrl(media)} className="m-2 h-10 w-[250px] max-w-full" />;
  if (media.type === "video") return <video controls aria-label={name} src={mediaUrl(media)} className="max-h-64 w-full bg-black" />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={mediaUrl(media)} alt={name} className="max-h-64 w-full object-cover" />;
}

export function WhatsAppGroupPreview({ message, groupName, members, time }: { message: PreviewMessage; groupName: string; members: number; time: string }) {
  // O link curto de verdade é criado no envio, com um código só desta mensagem.
  const host = typeof window === "undefined" ? "" : window.location.host;
  const empty = !message.text.trim() && !message.media && !message.link;
  return (
    <div aria-label="Prévia no WhatsApp" role="group" className="overflow-hidden rounded-[24px] border border-[#222e35] bg-[#0b141a] text-[#e9edef]">
      <div className="flex items-center gap-3 bg-[#202c33] px-4 py-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#6a7175]"><Users size={18} aria-hidden /></span>
        <span className="min-w-0">
          <span className="block truncate text-[14px] font-medium">{groupName}</span>
          <span className="block text-[12px] text-[#aebac1]">{members.toLocaleString("pt-BR")} participantes</span>
        </span>
      </div>
      <div className="flex min-h-[280px] flex-col justify-end p-4">
        {empty ? (
          <p className="m-auto max-w-[220px] text-center text-[13px] text-[#aebac1]">Escreva ou anexe algo para ver como chega no grupo.</p>
        ) : (
          <div className="ml-auto max-w-[300px] overflow-hidden rounded-[10px] rounded-tr-[3px] bg-[#005c4b] text-[14px] leading-snug">
            {message.forwarded && <p className="flex items-center gap-1 px-3 pt-1.5 text-[12px] italic text-[#a6cfc5]"><Forward size={13} aria-hidden /> Encaminhada</p>}
            {message.media && <MediaContent media={message.media} />}
            {(message.text.trim() || message.link) && (
              <p className="whitespace-pre-wrap break-words px-3 pt-2">
                {bold(message.text.trim())}
                {message.link && (
                  <>
                    {message.text.trim() ? "\n\n" : ""}
                    <strong>{message.link.label || "Texto do link"}</strong>
                    {"\n"}
                    <span className="text-[#53bdeb] underline">{host}/g/A1B2C3D4</span>
                  </>
                )}
              </p>
            )}
            <p className="px-3 pb-1.5 text-right text-[11px] text-[#a6cfc5]">{time}</p>
          </div>
        )}
      </div>
    </div>
  );
}
