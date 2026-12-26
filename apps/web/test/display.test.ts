import { describe, expect, it } from "vitest";
import { defaultDisplay, readDisplay } from "../app/display";

const cookie = (value: unknown) => `__session=abc; z3display=${encodeURIComponent(JSON.stringify(value))}`;

describe("display cookie", () => {
  it("reads a stored display", () => {
    expect(readDisplay(cookie({ phosphor: "amber", mode: "print", chiptune: true }))).toEqual({
      phosphor: "amber",
      mode: "print",
      chiptune: true,
    });
  });

  it("falls back to the default for a missing, mangled or unknown cookie", () => {
    expect(readDisplay(null)).toEqual(defaultDisplay);
    expect(readDisplay("z3display=%7Bnot-json")).toEqual(defaultDisplay);
    expect(readDisplay(cookie({ phosphor: "<script>", mode: 3, chiptune: "yes" }))).toEqual(defaultDisplay);
  });
});
