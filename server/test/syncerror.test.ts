import { describe, it, expect } from "vitest";
import net from "node:net";
import { describeError } from "../src/sync.js";

const sysErr = (code: string, address: string, port: number) => Object.assign(new Error(`connect ${code} ${address}:${port}`), { code, address, port });

describe("mesaj de eroare la sincronizare", () => {
  it("desface AggregateError în motivele reale", () => {
    const e = new AggregateError([sysErr("ETIMEDOUT", "1.2.3.4", 993), sysErr("ENETUNREACH", "2a00::1", 993)]);
    const m = describeError(e);
    expect(m).not.toContain("AggregateError");
    expect(m).toContain("ETIMEDOUT 1.2.3.4:993");
    expect(m).toContain("ENETUNREACH 2a00::1:993");
    expect(m).toMatch(/^Nu mă pot conecta/);
  });

  it("explică parola greșită și păstrează răspunsul serverului", () => {
    const e = Object.assign(new Error("Command failed"), { authenticationFailed: true, responseText: "Invalid credentials" });
    expect(describeError(e)).toBe("Autentificare eșuată: utilizator sau parolă greșită (Invalid credentials)");
    const f = Object.assign(new Error("Command failed"), { responseText: "Too many connections", executedCommand: "A1 SELECT INBOX" });
    expect(describeError(f)).toBe("Command failed · Too many connections · A1 SELECT INBOX");
  });

  it("dă motivul real pentru un port închis", async () => {
    const srv = net.createServer().listen(0, "127.0.0.1");
    await new Promise((r) => srv.once("listening", r));
    const port = (srv.address() as net.AddressInfo).port;
    await new Promise((r) => srv.close(r));
    const err = await new Promise<Error>((resolve) => net.connect({ host: "localhost", port, autoSelectFamily: true }).on("error", resolve));
    expect(describeError(err)).toContain("ECONNREFUSED");
  });
});
