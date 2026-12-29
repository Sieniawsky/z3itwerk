import { sync } from "@z3itwerk/scraper";
import { readSecret } from "./deps.server";
import { type Email, checkLeagues } from "./pipeline.server";
import { postgresUrl } from "./pool.server";
import { type Linked as SyncLinked, parseCredentials } from "./sync-worker";

type Linked = SyncLinked & { Alerts: { sender: string }; AlertRecipient: { value: string } };

/**
 * Lambda entry point of the Automatic pipeline's checks: the schedule invokes it every 3 hours for every Active league,
 * and the web app with `leagueId` when the scheduler re-runs a stopped pipeline.
 */
export async function handler(event: { leagueId?: unknown } | undefined): Promise<void> {
  const { Resource } = await import("sst/resource");
  const links = Resource as unknown as Linked;
  const leagueId = typeof event?.leagueId === "string" ? event.leagueId : undefined;
  // Every email links to the app, so refuse to send any with a broken link.
  if (!process.env.APP_URL) throw new Error("APP_URL is not configured");
  await checkLeagues(
    {
      databaseUrl: postgresUrl(links.Database),
      appUrl: process.env.APP_URL,
      fetchLeague: async (leagueUrl) =>
        sync(leagueUrl, parseCredentials(await readSecret(process.env.TUC_CREDENTIALS_SECRET_ID))),
      sendEmail: (email) => sendEmail(links, email),
    },
    leagueId,
  );
}

async function sendEmail(links: Linked, email: Email): Promise<void> {
  const { SESv2Client, SendEmailCommand } = await import("@aws-sdk/client-sesv2");
  await new SESv2Client({}).send(
    new SendEmailCommand({
      FromEmailAddress: links.Alerts.sender,
      Destination: { ToAddresses: [links.AlertRecipient.value] },
      Content: { Simple: { Subject: { Data: email.subject }, Body: { Text: { Data: email.text } } } },
    }),
  );
}
