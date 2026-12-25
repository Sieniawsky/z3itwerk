import { expect, it } from "vitest";
import { SyncNotImplemented, sync } from "../src/index";

it("does not contact TUC", async () => {
  await expect(sync("https://www.tuc.org/zuluru/leagues/monday-west")).rejects.toBeInstanceOf(
    SyncNotImplemented,
  );
});
