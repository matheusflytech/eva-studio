import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  groupDispatch: { findUnique: vi.fn(), update: vi.fn() },
  groupLinkVisitor: { createMany: vi.fn() },
  $transaction: vi.fn(async () => []),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/prisma", () => ({ prisma: db }));
vi.mock("@/lib/server/rate-limit", () => ({ checkRateLimit: vi.fn(async () => ({ allowed: true })), getClientIp: () => "1.2.3.4" }));

import { GET } from "./route";

const PHONE = "Mozilla/5.0 (Linux; Android 14) Chrome/126.0 Mobile";
const call = (code: string, userAgent = PHONE) => GET(new Request(`http://localhost/g/${code}`, { headers: { "user-agent": userAgent } }), { params: Promise.resolve({ code }) });

beforeEach(() => {
  vi.clearAllMocks();
  db.groupDispatch.findUnique.mockResolvedValue({ id: "d1", linkUrl: "https://exemplo.com/vaga" });
});

describe("GET /g/[code]", () => {
  it("código inválido ou desconhecido: 404", async () => {
    expect((await call("../x")).status).toBe(404);
    db.groupDispatch.findUnique.mockResolvedValue(null);
    expect((await call("ABCD2345")).status).toBe(404);
  });

  it("abre o endereço cadastrado e conta a pessoa sem guardar o IP", async () => {
    const r = await call("abcd2345");
    expect(r.headers.get("location")).toBe("https://exemplo.com/vaga");
    expect(db.groupDispatch.update).toHaveBeenCalledWith({ where: { id: "d1" }, data: { clicks: { increment: 1 } } });
    expect(JSON.stringify(db.groupLinkVisitor.createMany.mock.calls)).not.toContain("1.2.3.4");
  });

  it("robô de prévia abre, mas não conta", async () => {
    expect((await call("ABCD2345", "WhatsApp/2.23.20.0")).status).toBe(302);
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});
