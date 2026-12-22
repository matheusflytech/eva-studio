import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/server/permissions";
import { ehTabelaAusente } from "@/lib/server/contratos";
import { createDispatch, exportRows, listDispatches, NOT_READY } from "@/lib/server/group-campaigns";
import { paraCsv } from "@/lib/disparos/situacao";

// O envio imediato já coloca os grupos na fila dentro do pedido.
export const maxDuration = 60;

const COLUMNS = ["campaign", "group", "chip", "at", "message", "status", "error", "members", "delivered", "read", "link", "link_clicks", "link_visitors"];

// GET ?days=7|30|90 &campaign=<id> &format=csv
export async function GET(request: Request) {
  const ctx = await requirePermission("read");
  if ("error" in ctx) return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  const query = new URL(request.url).searchParams;
  const days = Math.min(90, Math.max(1, Math.round(Number(query.get("days"))) || 30));
  const campaign = query.get("campaign");
  try {
    if (query.get("format") === "csv") {
      return new Response(paraCsv(COLUMNS, await exportRows(ctx.orgId, days, campaign)), {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="campanhas-${new Date().toISOString().slice(0, 10)}.csv"`,
        },
      });
    }
    return NextResponse.json(await listDispatches(ctx.orgId, days, campaign));
  } catch (e) {
    if (ehTabelaAusente(e)) return NextResponse.json({ available: false, days, dispatches: [], readsPerDay: [] });
    throw e;
  }
}

export async function POST(request: Request) {
  const ctx = await requirePermission("broadcasts:send");
  if ("error" in ctx) return NextResponse.json({ error: ctx.error }, { status: ctx.status });
  const body = (await request.json().catch(() => null)) ?? {};
  try {
    const r = await createDispatch(ctx.orgId, ctx.userId, body);
    if (!r.ok) return NextResponse.json({ error: r.erro }, { status: r.status });
    return NextResponse.json({ id: r.dispatchId }, { status: 201 });
  } catch (e) {
    if (ehTabelaAusente(e)) return NextResponse.json({ error: NOT_READY }, { status: 409 });
    throw e;
  }
}
