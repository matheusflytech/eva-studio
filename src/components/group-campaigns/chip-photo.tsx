import { Smartphone } from "lucide-react";

/** Foto do WhatsApp do chip; sem foto (ou privada), um celular. */
export function ChipPhoto({ photo, size }: { photo: string | null; size: number }) {
  return (
    <span className="flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-raised text-text-secondary" style={{ width: size, height: size }}>
      {photo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={photo} alt="" className="h-full w-full object-cover" />
      ) : (
        <Smartphone size={Math.round(size * 0.45)} aria-hidden />
      )}
    </span>
  );
}
