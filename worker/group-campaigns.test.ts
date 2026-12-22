import { describe, expect, it, vi } from "vitest";
import { canPost, createReceiptBuffer, saveChannelProfile } from "./group-campaigns.js";

describe("canPost", () => {
  const me = { id: "5511999990001:12@s.whatsapp.net", lid: "987:12@lid" };
  it("grupo aberto deixa; só administradores exige ser administrador, por número ou lid", () => {
    expect(canPost({ announce: false }, me)).toBe(true);
    expect(canPost({ announce: true, participants: [{ id: "5511999990001@s.whatsapp.net", admin: null }] }, me)).toBe(false);
    expect(canPost({ announce: true, participants: [{ id: "987@lid", admin: "admin" }] }, me)).toBe(true);
  });
});

describe("createReceiptBuffer", () => {
  it("espera uma rodada, junta os recibos da mesma pessoa e não guarda o número", async () => {
    const query = vi.fn(async (sql: string, _params?: unknown[]) => ({ rows: sql.startsWith("insert") ? [{ queueItemId: "q1" }] : [] }));
    const buffer = createReceiptBuffer({ query });
    buffer.add("m1", "5511988887777@s.whatsapp.net", false);
    buffer.add("m1", "5511988887777:3@s.whatsapp.net", true);
    buffer.add("m1", "5511977776666@s.whatsapp.net", false);
    await buffer.flush();
    expect(query).not.toHaveBeenCalled();
    await buffer.flush();
    const params = query.mock.calls[0][1] as unknown[][];
    expect(params[0]).toEqual(["m1", "m1"]);
    expect(params[2]).toEqual([true, false]);
    expect(JSON.stringify(params)).not.toContain("5511");
  });

  it("banco fora: o lote volta e é gravado na próxima", async () => {
    const query = vi.fn().mockRejectedValueOnce(new Error("fora")).mockResolvedValue({ rows: [] });
    const buffer = createReceiptBuffer({ query });
    buffer.add("m1", "1@s.whatsapp.net", true);
    await buffer.flush();
    await expect(buffer.flush()).rejects.toThrow("fora");
    await buffer.flush();
    expect(query.mock.calls[1][1][2]).toEqual([true]);
  });
});

describe("saveChannelProfile", () => {
  const sock = (url: () => Promise<string>) => ({ user: { id: "1@s.whatsapp.net", name: "Comercial" }, profilePictureUrl: url });
  it("guarda a foto como arquivo; sem foto, só o nome", async () => {
    const query = vi.fn(async (_sql: string, _params: unknown[]) => ({ rows: [] }));
    const image = async () => new Response(Buffer.from("x"), { headers: { "content-type": "image/jpeg" } });
    await saveChannelProfile({ query }, "c1", sock(async () => "https://pps/x"), image as never);
    expect(query.mock.calls[0][1]).toEqual(["c1", "Comercial", "data:image/jpeg;base64,eA=="]);
    await saveChannelProfile({ query }, "c1", sock(async () => { throw new Error("404"); }));
    expect(query.mock.calls[1][1]).toEqual(["c1", "Comercial", null]);
  });
});
