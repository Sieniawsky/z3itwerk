import { Button, Flex, Heading, Text, Theme } from "@radix-ui/themes";
import { type ReactNode, useEffect, useState } from "react";
import {
  isRouteErrorResponse,
  Link,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  useRouteError,
  useRouteLoaderData,
} from "react-router";
import type { LinksFunction } from "react-router";
import plexMono from "@fontsource/ibm-plex-mono/400.css?url";
import plexMonoBold from "@fontsource/ibm-plex-mono/600.css?url";
import vt323 from "@fontsource/vt323/400.css?url";
import radix from "@radix-ui/themes/styles.css?url";
import { BusyLayer } from "./busy";
import { defaultDisplay, DisplayContext, phosphors, readDisplay } from "./display";
import stylesheet from "./app.css?url";
import favicon from "./favicon.svg?url";

export const links: LinksFunction = () => [
  { rel: "icon", type: "image/svg+xml", href: favicon },
  ...[radix, plexMono, plexMonoBold, vt323, stylesheet].map((href) => ({ rel: "stylesheet", href })),
];

export function loader({ request }: { request: Request }) {
  return { display: readDisplay(request.headers.get("Cookie")) };
}

// Auto mode follows the system: picked before first paint, so a light system never flashes the CRT.
const systemMode = `if(!document.documentElement.className)document.documentElement.className=matchMedia("(prefers-color-scheme: light)").matches?"light":"dark"`;

export function Layout({ children }: { children: ReactNode }) {
  const [display, setDisplay] = useState(useRouteLoaderData<typeof loader>("root")?.display ?? defaultDisplay);
  const [, , accentColor, grayColor] = phosphors.find(([id]) => id === display.phosphor)!;

  useEffect(() => {
    if (display.mode !== "auto") return;
    const query = matchMedia("(prefers-color-scheme: light)");
    const follow = () => (document.documentElement.className = query.matches ? "light" : "dark");
    follow();
    query.addEventListener("change", follow);
    return () => query.removeEventListener("change", follow);
  }, [display.mode]);

  return (
    <html
      lang="en"
      className={display.mode === "print" ? "light" : display.mode === "crt" ? "dark" : undefined}
      suppressHydrationWarning
    >
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <Meta />
        <Links />
        <script dangerouslySetInnerHTML={{ __html: systemMode }} />
      </head>
      <body>
        <DisplayContext.Provider value={{ display, setDisplay }}>
          <Theme accentColor={accentColor} grayColor={grayColor} radius="none" data-phosphor={display.phosphor}>
            {children}
          </Theme>
        </DisplayContext.Provider>
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  return (
    <>
      <div id="app">
        <Outlet />
      </div>
      <BusyLayer />
    </>
  );
}

export function ErrorBoundary() {
  const error = useRouteError();
  const known = isRouteErrorResponse(error);
  return (
    <Flex className="guru" direction="column" align="center" justify="center" gap="4" p="4">
      <div className="guru-box" role="alert">
        <Heading as="h1" size="6">
          {known ? `Error ${error.status}` : "Software failure"}
        </Heading>
        <Text as="p">
          {known
            ? String(error.data)
            : "The request did not come back. A cold database can outlast the gateway: it is probably awake now."}
        </Text>
      </div>
      <Flex gap="3">
        <Button onClick={() => window.location.reload()}>Retry</Button>
        <Button variant="outline" asChild>
          <Link to="/leagues" reloadDocument>
            Leagues
          </Link>
        </Button>
      </Flex>
    </Flex>
  );
}

export function meta() {
  return [{ title: "z3itwerk" }];
}
