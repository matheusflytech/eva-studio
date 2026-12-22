import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/server/permissions";
import { deleteCampaign, saveCampaign } from "@/lib/server/group-campaigns";

type Params = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, { params }: Params) {
  const ctx = await requirePermission("broadcasts:send");
  if ("error" in ctx) return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  const body = (await request.json().catch(() => null)) ?? {};
  const r = await saveCampaign(ctx.orgId, ctx.userId, { id: (await params).id, name: body.name, groupIds: body.groupIds });
  if (!r.ok) return NextResponse.json({ error: r.erro }, { status: r.status });
  return NextResponse.json({ campaign: r.campaign });
}

export async function DELETE(_request: Request, { params }: Params) {
  const ctx = await requirePermission("broadcasts:send");
  if ("error" in ctx) return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  const r = await deleteCampaign(ctx.orgId, (await params).id);
  if (!r.ok) return NextResponse.json({ error: r.erro }, { status: r.status });
  return NextResponse.json({ ok: true });
}
