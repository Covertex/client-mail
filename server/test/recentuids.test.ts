import { describe, it, expect } from "vitest";
import type { ImapFlow } from "imapflow";
import { recentUids, uidSearch } from "../src/sync.js";

// Minimal stand-in for ImapFlow.search: answers by query kind.
const fake = (answers: { since?: number[] | false; seq?: number[] | false }) =>
  ({ search: async (q: Record<string, unknown>) => ("since" in q ? answers.since : "seq" in q ? answers.seq : false) }) as unknown as ImapFlow;

describe("prima încărcare a unui dosar", () => {
  it("o căutare refuzată de server e eroare, nu dosar gol", async () => {
    await expect(uidSearch(fake({ since: false }), { since: new Date() })).rejects.toThrow(/refuzat/);
    await expect(recentUids(fake({ since: false }), 5000)).rejects.toThrow(/refuzat/);
  });

  it("aduce doar mesajele recente, cel mult ultimele 2000", async () => {
    const many = Array.from({ length: 5000 }, (_, i) => i + 1);
    const r = await recentUids(fake({ since: many }), 100000);
    expect(r.length).toBe(2000);
    expect(r[0]).toBe(3001);
    expect(r.at(-1)).toBe(5000);
  });

  it("fără mesaje recente aduce ultimele mesaje din dosar", async () => {
    expect(await recentUids(fake({ since: [], seq: [70, 71, 72] }), 300)).toEqual([70, 71, 72]);
  });

  it("dosar gol: nicio căutare", async () => {
    expect(await recentUids(fake({}), 0)).toEqual([]);
  });
});
