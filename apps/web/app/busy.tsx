import { Button } from "@radix-ui/themes";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { useNavigation } from "react-router";
import { startChiptune, stopChiptune } from "./chiptune";
import { useDisplay, writeDisplay } from "./display";

/** Rewrite freely: the cracktro scroller's text. */
export const scrollText =
  "Z3ITWERK PRESENTS ... A FAIR SCHEDULE FOR EVERY WEEK ... " +
  "THE DATABASE NAPS AFTER FIVE IDLE MINUTES AND IS NOW BEING POKED AWAKE ... " +
  "GREETZ FLY OUT TO EVERY TUC CAPTAIN WHO EVER FILED A TIMESLOT REQUEST ... " +
  "TO THE Z3 SOLVER FOR NEVER COMPLAINING ... TO AURORA FOR ALWAYS WAKING UP EVENTUALLY ... " +
  "AND TO EVERYONE STILL PLAYING THE 11PM GAME ... ";

/** Status lines for a slow request, by the seconds waited before each shows. */
const waits: Array<[number, string]> = [
  [0, "WAKING THE DATABASE ... IT NAPS AFTER 5 IDLE MINUTES"],
  [10, "COLD LAMBDA DETECTED ... WARMING THE CAPACITORS"],
  [20, "AURORA IS STRETCHING ... USUALLY UNDER 30 SECONDS"],
  [30, "STILL HERE. IF THE GATEWAY GIVES UP, HIT RETRY: THE DATABASE WILL BE AWAKE BY THEN"],
];

const lockAfter = 300;
const cracktroAfter = 3000;

/**
 * Blocks the app while a page load or form post is in flight: after 300ms the page goes inert under a progress bar
 * and the pressed button blinks; after 3s a cracktro explains the wait, which is usually Aurora resuming.
 */
export function BusyLayer() {
  const busy = useNavigation().state !== "idle";
  const { display, setDisplay } = useDisplay();
  const [elapsed, setElapsed] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const submitter = useRef<HTMLElement | null>(null);

  useEffect(() => {
    // Capture phase: React Router's Form stops the native submit before it would bubble to a listener.
    const remember = (event: SubmitEvent) => (submitter.current = event.submitter);
    document.addEventListener("submit", remember, true);
    return () => document.removeEventListener("submit", remember, true);
  }, []);

  useEffect(() => {
    if (!busy) {
      setElapsed(0);
      submitter.current = null;
      return;
    }
    const start = Date.now();
    const timer = setInterval(() => setElapsed(Date.now() - start), 100);
    return () => clearInterval(timer);
  }, [busy]);

  const locked = busy && elapsed >= lockAfter;
  const cracktro = busy && elapsed >= cracktroAfter;

  useEffect(() => {
    if (!locked) return;
    // Everything but this layer, dialogs in portals included, stops taking clicks and keys.
    const app = document.getElementById("app");
    const blocked = [app, ...document.body.children].filter(
      (element): element is HTMLElement => element instanceof HTMLElement && !element.contains(root.current),
    );
    blocked.forEach((element) => (element.inert = true));
    const pressed = submitter.current;
    pressed?.setAttribute("data-pending", "");
    return () => {
      blocked.forEach((element) => (element.inert = false));
      pressed?.removeAttribute("data-pending");
    };
  }, [locked]);

  useEffect(() => {
    if (!cracktro || !display.chiptune) return;
    startChiptune();
    return stopChiptune;
  }, [cracktro, display.chiptune]);

  const seconds = Math.floor(elapsed / 1000);
  const message = waits.filter(([after]) => seconds >= after).at(-1)![1];
  return (
    <div ref={root}>
      {locked ? <div className="busy-bar" role="progressbar" aria-label="Loading" /> : null}
      {cracktro ? (
        <div className="cracktro" role="status" aria-live="polite">
          <div className="copper" aria-hidden>
            {[0, 1, 2, 3, 4].map((bar) => (
              <span key={bar} style={{ "--bar": bar } as CSSProperties} />
            ))}
          </div>
          <p className="cracktro-logo">Z3ITWERK</p>
          <p className="cracktro-status">{message}</p>
          <p className="cracktro-clock">T+{seconds}s</p>
          <div className="scroller" aria-hidden>
            <div className="scroller-track">
              {[...scrollText].map((char, index) => (
                <span key={index} style={{ "--char": index } as CSSProperties}>
                  {char === " " ? "\u00a0" : char}
                </span>
              ))}
            </div>
          </div>
          <Button
            variant="outline"
            onClick={() => {
              const next = { ...display, chiptune: !display.chiptune };
              writeDisplay(next);
              setDisplay(next);
            }}
          >
            ♪ Music {display.chiptune ? "on" : "off"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
