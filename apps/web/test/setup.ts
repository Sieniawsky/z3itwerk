import "@testing-library/jest-dom/vitest";
import { URLSearchParams } from "node:url";

// jsdom swaps in its own URLSearchParams, which Node's Request (undici) rejects as a body.
globalThis.URLSearchParams = URLSearchParams as typeof globalThis.URLSearchParams;

// jsdom has no ResizeObserver, which Radix measures controls with.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
