import "@testing-library/jest-dom/vitest";
import { URLSearchParams } from "node:url";
import { transferableAbortController } from "node:util";

// jsdom swaps in its own URLSearchParams, which Node's Request (undici) rejects as a body.
globalThis.URLSearchParams = URLSearchParams as typeof globalThis.URLSearchParams;

// Likewise its AbortController, whose signal Node 24's Request rejects; this restores Node's own.
const nodeAbortController = transferableAbortController();
globalThis.AbortController = nodeAbortController.constructor as typeof AbortController;
globalThis.AbortSignal = nodeAbortController.signal.constructor as typeof AbortSignal;

// jsdom has no ResizeObserver, which Radix measures controls with.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
