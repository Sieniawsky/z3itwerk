import { useEffect } from "react";
import { useRevalidator } from "react-router";

/** Reloads the page's data every two seconds while a background Sync or Run is running. */
export function usePollWhile(running: boolean) {
  const revalidator = useRevalidator();
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      if (revalidator.state === "idle") void revalidator.revalidate();
    }, 2000);
    return () => clearInterval(timer);
  }, [running, revalidator]);
}
