import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/server/permissions";
import { cancelDispatch, getDispatch, resendFailed } from "@/lib/server/group-campaigns";

export const maxDuration = 60;

type Params = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Params) {
  const ctx = await requirePermission("read");
  if ("error" in ctx) return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  const found = await getDispatch(ctx.orgId, (await params).id);
  if (!found) return NextResponse.json({ error: "Disparo não encontrado." }, { status: 404 });
  return NextResponse.json(found);
}

// Body: { action: "cancel" } ou { action: "resend" } (só os grupos que falharam).
export async function PATCH(request: Request, { params }: Params) {
  const ctx = await requirePermission("broadcasts:send");
  if ("error" in ctx) return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  const { id } = await params;
  const action = (await request.json().catch(() => null))?.action;
  if (action !== "cancel" && action !== "resend") return NextResponse.json({ error: "Ação inválida." }, { status: 400 });

  const r = action === "cancel" ? await cancelDispatch(ctx.orgId, id) : await resendFailed(ctx.orgId, ctx.userId, id);
  if (!r.ok) return NextResponse.json({ error: r.erro }, { status: r.status });
  return NextResponse.json({ ok: true, id: "dispatchId" in r ? r.dispatchId : id });
}
