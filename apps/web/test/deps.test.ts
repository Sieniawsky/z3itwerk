import { describe, expect, it } from "vitest";
import { sstLinks } from "../app/deps.server";

type SstResource = {
  Database: {
    host: string;
    port: number;
    username: string;
    password: string;
    database: string;
  };
  Engine: { name: string };
  SyncWorker: { name: string };
  RunWorker: { name: string };
};

function linkedResource(): SstResource {
  const links: SstResource = {
    Database: {
      host: "db.internal",
      port: 5432,
      username: "app",
      password: "secret",
      database: "z3itwerk",
    },
    Engine: { name: "z3itwerk-dev-Engine" },
    SyncWorker: { name: "z3itwerk-dev-SyncWorker" },
    RunWorker: { name: "z3itwerk-dev-RunWorker" },
  };
  return new Proxy(links, {
    get(target, prop, receiver) {
      if (prop === "then") {
        throw new Error('"then" is not linked in your sst.config.ts');
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

describe("SST resource links", () => {
  it("reads the database and engine links from the SST resource proxy", async () => {
    const links = await sstLinks(async () => ({ Resource: linkedResource() }));
    expect(links.Database.host).toBe("db.internal");
    expect(links.Engine.name).toBe("z3itwerk-dev-Engine");
    expect(links.SyncWorker.name).toBe("z3itwerk-dev-SyncWorker");
    expect(links.RunWorker.name).toBe("z3itwerk-dev-RunWorker");
  });
});
