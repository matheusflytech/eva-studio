import { describe, expect, it } from "vitest";
import { dispatchStatus, fillDays, isPreviewBot, messageWithLink, planDispatch, targetStatus, validUrl } from "./rules";

describe("planDispatch", () => {
  it("grupo em dois chips recebe uma vez, pelo que está conectado", () => {
    const groups = [{ jid: "a", channelId: "off" }, { jid: "a", channelId: "on" }, { jid: "b", channelId: "on" }, { jid: "c", channelId: "off" }];
    expect(planDispatch(groups, new Set(["on"])).map((g) => `${g.jid}:${g.channelId}`)).toEqual(["a:on", "b:on", "c:off"]);
  });
});

describe("situação", () => {
  it("do disparo: um chip saindo vale pelo conjunto", () => {
    expect(dispatchStatus(["done", "sending"])).toBe("sending");
    expect(dispatchStatus(["scheduled", "scheduled"])).toBe("scheduled");
    expect(dispatchStatus(["done", "canceled"])).toBe("canceled");
    expect(dispatchStatus(["done", "done"])).toBe("done");
  });
  it("do grupo: cancelado não apaga o que já saiu", () => {
    expect(targetStatus("canceled", "sent")).toBe("sent");
    expect(targetStatus("canceled", "pending")).toBe("canceled");
    expect(targetStatus("scheduled")).toBe("scheduled");
    expect(targetStatus("sending", "pending")).toBe("queued");
  });
});

describe("link", () => {
  it("só aceita http(s) com domínio", () => {
    expect(validUrl("https://exemplo.com/a?b=1")).toBe(true);
    for (const bad of ["javascript:alert(1)", "exemplo.com", "https://localhost", "https://banco.com@golpe.com", ""]) expect(validUrl(bad)).toBe(false);
  });
  it("entra embaixo do texto, ou sozinho", () => {
    expect(messageWithLink("Oi", { label: "Entrar", url: "https://x.co/g/A" })).toBe("Oi\n\n*Entrar*\nhttps://x.co/g/A");
    expect(messageWithLink("", { label: "Entrar", url: "u" })).toBe("*Entrar*\nu");
    expect(messageWithLink("Oi", null)).toBe("Oi");
  });
  it("prévia do WhatsApp não é clique; navegador é", () => {
    expect(isPreviewBot("WhatsApp/2.23.20.0")).toBe(true);
    expect(isPreviewBot(null)).toBe(true);
    expect(isPreviewBot("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36")).toBe(false);
  });
});

it("fillDays usa o dia de Brasília e preenche os vazios", () => {
  expect(fillDays([{ day: "2026-12-21", reads: 4 }], 2, Date.parse("2026-12-23T01:00:00Z"))).toEqual([{ day: "2026-12-21", reads: 4 }, { day: "2026-12-22", reads: 0 }]);
});
