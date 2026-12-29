import { Badge, Button, Dialog, DropdownMenu, Flex, Heading, IconButton, TabNav, Text } from "@radix-ui/themes";
import type { ReactNode } from "react";
import { Form, Link, useLocation } from "react-router";
import { modes, phosphors, useDisplay, writeDisplay } from "./display";
import { LeagueSwitcher } from "./league-switcher";
import type { League } from "./leagues.server";

/** The frame every signed-in page sits in: league sidebar (a drawer on phones), header and display picker. */
export function Shell(props: {
  leagues: League[];
  current?: League;
  syncing?: boolean;
  solving?: boolean;
  children: ReactNode;
}) {
  const { current } = props;
  const sidebar = (
    <>
      <Link to="/leagues" className="logo">
        Z3ITWERK
      </Link>
      <LeagueSwitcher leagues={props.leagues} currentId={current?.id} />
      <Button asChild variant="soft" mt="4">
        <Link to="/leagues">+ Add league</Link>
      </Button>
      <Flex mt="auto" pt="4" justify="between" align="center" gap="2">
        <DisplayPicker />
        <Form method="post" action="/logout">
          <Button type="submit" variant="ghost" size="1" color="gray">
            Log out
          </Button>
        </Form>
      </Flex>
    </>
  );
  return (
    <div className="shell">
      <aside className="sidebar">{sidebar}</aside>
      <div className="shell-main">
        <header className="topbar">
          <Flex align="center" gap="3" wrap="wrap">
            <Dialog.Root>
              <Dialog.Trigger>
                <IconButton className="menu-button" variant="outline" aria-label="Open leagues">
                  ≡
                </IconButton>
              </Dialog.Trigger>
              <Dialog.Content className="drawer" aria-describedby={undefined}>
                <Dialog.Title>Leagues</Dialog.Title>
                <Flex direction="column" minHeight="80vh">
                  {sidebar}
                </Flex>
              </Dialog.Content>
            </Dialog.Root>
            <Text size="7" className="topbar-title">
              {current ? (current.name ?? current.tucUrl) : "Leagues"}
            </Text>
            {current?.past ? <Badge color="gray">PAST</Badge> : null}
            {props.syncing ? <Badge className="live">● SYNCING</Badge> : null}
            {props.solving ? <Badge className="live">● SOLVING</Badge> : null}
          </Flex>
          {current ? <LeagueTabs league={current} /> : null}
        </header>
        <main className="content">{props.children}</main>
      </div>
    </div>
  );
}

function LeagueTabs({ league }: { league: League }) {
  const page = useLocation().pathname.split("/")[3] ?? "";
  const tabs = [
    ["", "Overview"],
    ["fairness", "Fairness"],
    ...(league.past ? [["backtests", "Backtest"]] : [["generate", "Generate"]]),
  ];
  return (
    <TabNav.Root mt="2" aria-label="League pages">
      {tabs.map(([path, label]) => (
        // A Run's Review page belongs under Generate, a TUC week under Fairness.
        <TabNav.Link
          key={path}
          asChild
          active={page === path || (page === "runs" && path === "generate") || (page === "weeks" && path === "fairness")}
        >
          <Link to={`/leagues/${league.id}${path ? `/${path}` : ""}`}>{label}</Link>
        </TabNav.Link>
      ))}
    </TabNav.Root>
  );
}

function DisplayPicker() {
  const { display, setDisplay } = useDisplay();
  const change = (next: typeof display) => {
    writeDisplay(next);
    setDisplay(next);
  };
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger>
        <Button variant="ghost" size="1">
          <Text>DISPLAY: {display.phosphor.toUpperCase()}</Text>
          <DropdownMenu.TriggerIcon />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content>
        <DropdownMenu.Label>Phosphor</DropdownMenu.Label>
        <DropdownMenu.RadioGroup
          value={display.phosphor}
          onValueChange={(phosphor) => change({ ...display, phosphor: phosphor as typeof display.phosphor })}
        >
          {phosphors.map(([id, label]) => (
            <DropdownMenu.RadioItem key={id} value={id}>
              {label}
            </DropdownMenu.RadioItem>
          ))}
        </DropdownMenu.RadioGroup>
        <DropdownMenu.Separator />
        <DropdownMenu.Label>Screen</DropdownMenu.Label>
        <DropdownMenu.RadioGroup
          value={display.mode}
          onValueChange={(mode) => change({ ...display, mode: mode as typeof display.mode })}
        >
          {modes.map(([id, label]) => (
            <DropdownMenu.RadioItem key={id} value={id}>
              {label}
            </DropdownMenu.RadioItem>
          ))}
        </DropdownMenu.RadioGroup>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
}

/** A framed section with its title set into the top border, like a demo's info box. */
export function Panel({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section className={`panel ${className ?? ""}`}>
      <Heading as="h2" size="5" className="panel-title">
        {title}
      </Heading>
      {children}
    </section>
  );
}

/** A form control under its label; the label wraps the control, so the control takes its accessible name. */
export function Field({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <label className={wide ? "field field-wide" : "field"}>
      <Text size="2" className="field-label">
        {label}
      </Text>
      {children}
    </label>
  );
}
