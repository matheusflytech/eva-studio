import { NextResponse } from "next/server";
import { prisma } from "@/lib/db/prisma";
import { checkRateLimit, getClientIp } from "@/lib/server/rate-limit";
import { ipHash } from "@/lib/server/marketing";
import { isPreviewBot } from "@/lib/group-campaigns/rules";

const notFound = () => new NextResponse("Link não encontrado.", { status: 404 });

// Link curto das campanhas de grupos: conta o clique e abre o endereço que a
// pessoa cadastrou. Público: quem clica é o participante do grupo, sem login.
export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }) {
  const code = (await params).code.toUpperCase();
  if (!/^[A-Z2-9]{8}$/.test(code)) return notFound();
  const dispatch = await prisma.groupDispatch.findUnique({ where: { linkCode: code }, select: { id: true, linkUrl: true } });
  if (!dispatch?.linkUrl) return notFound();

  const ip = getClientIp(request);
  // Robô de prévia e excesso do mesmo IP abrem do mesmo jeito, só não contam.
  if (!isPreviewBot(request.headers.get("user-agent")) && (await checkRateLimit(`glink:${code}:${ip}`, 30, 60)).allowed) {
    // Operadora divide um IP entre muita gente: o navegador ajuda a separar.
    const visitorHash = ipHash(`${ip}|${request.headers.get("user-agent")}`, code);
    await prisma
      .$transaction([
        prisma.groupDispatch.update({ where: { id: dispatch.id }, data: { clicks: { increment: 1 } } }),
        prisma.groupLinkVisitor.createMany({ data: [{ dispatchId: dispatch.id, visitorHash }], skipDuplicates: true }),
      ])
      .catch((e) => console.error("[g] falha ao gravar o clique", e instanceof Error ? e.message : e));
  }
  return NextResponse.redirect(dispatch.linkUrl, { status: 302, headers: { "Cache-Control": "no-store" } });
}
