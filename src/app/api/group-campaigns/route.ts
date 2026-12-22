import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/server/permissions";
import { ehTabelaAusente } from "@/lib/server/contratos";
import { listCampaigns, NOT_READY, saveCampaign } from "@/lib/server/group-campaigns";

// Campanhas de grupos: lista (com chips e grupos para escolher) e criação.
export async function GET() {
  const ctx = await requirePermission("read");
  if ("error" in ctx) return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  try {
    return NextResponse.json(await listCampaigns(ctx.orgId));
  } catch (e) {
    if (ehTabelaAusente(e)) return NextResponse.json({ available: false, chips: [], groups: [], campaigns: [] });
    throw e;
  }
}

export async function POST(request: Request) {
  const ctx = await requirePermission("broadcasts:send");
  if ("error" in ctx) return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  const body = (await request.json().catch(() => null)) ?? {};
  try {
    const r = await saveCampaign(ctx.orgId, ctx.userId, { name: body.name, groupIds: body.groupIds });
    if (!r.ok) return NextResponse.json({ error: r.erro }, { status: r.status });
    return NextResponse.json({ campaign: r.campaign }, { status: 201 });
  } catch (e) {
    if (ehTabelaAusente(e)) return NextResponse.json({ error: NOT_READY }, { status: 409 });
    throw e;
  }
}
