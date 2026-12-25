import { describe, expect, it } from "vitest";
import { parseCredentials } from "../app/sync-worker";

describe("TUC credentials secret", () => {
  it("reads the username and password", () => {
    expect(parseCredentials('{"username":"scheduler","password":"hunter2"}')).toEqual({
      username: "scheduler",
      password: "hunter2",
    });
  });

  it("rejects a malformed secret without repeating its value", () => {
    expect(() => parseCredentials("scheduler:hunter2")).toThrow(/must be JSON/);
    expect(() => parseCredentials("scheduler:hunter2")).not.toThrow(/hunter2/);
    expect(() => parseCredentials('{"username":"scheduler"}')).toThrow(/must be JSON/);
  });
});
