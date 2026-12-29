# Design guide: z3itwerk // CRT

The web app looks like a late-80s demoscene screen: phosphor text on a dark CRT, info boxes framed like a cracktro, and a real cracktro to fill the wait while Aurora wakes up. It is a personal tool, so quirks are welcome, but working pages stay readable: the effects are subtle everywhere except the wait screen.

## Building blocks

- **Radix Themes** (`@radix-ui/themes`) for every component: Button, TextField, Checkbox, Table, DataList, Callout, Dialog, AlertDialog, DropdownMenu, TabNav, Badge. `radius="none"` everywhere: pixel edges, no rounding.
- **Native controls where Radix loses accessibility or form behaviour**:
  - `<input type="range">` for the weight sliders, because a Radix Slider thumb cannot take a label.
  - `<select className="select">` for choices, because a Radix Select has no form value the tests can read.

  Both are styled in `app/app.css`.
- **Fonts**, self-hosted via Fontsource and both under the OFL:
  - VT323 for headings, panel titles, numbers that matter (`.meter`) and the cracktro.
  - IBM Plex Mono for everything else, so a 30-team table stays readable.

## Display: phosphor × screen

The display picker sits at the bottom of the sidebar. The choice is stored in the `z3display` cookie (`app/display.ts`) and read by the root loader, so the first paint already has the right palette.

| Phosphor | Radix accent / gray | CRT background | Text |
| --- | --- | --- | --- |
| Amiga (default) | cyan / mauve | `#0a0820` | neutral, magenta `--hot` |
| Green | green / sage | `#020d05` | tinted green |
| Amber | amber / sand | `#120a00` | tinted amber |
| C64 | indigo / slate | `#1d1a6b` | light blue on blue |

| Screen | Look |
| --- | --- |
| CRT | Dark: faint scanlines and vignette (`.radix-themes::after`), soft text glow. |
| Printout | Light: tractor-feed paper with green bars and punched margins, no glow. |
| Auto | Follows `prefers-color-scheme`. An inline script in `root.tsx` picks the screen before first paint. |

Use Radix tokens (`--accent-*`, `--gray-*`, `--color-background`), not hex values, so all eight combinations keep working. `--hot` is the one extra token: the highlight colour for panel titles, list bullets and numbers.

## Layout

- **Shell** (`app/shell.tsx`): a 16rem sidebar with the logo, the league list (Active / Past), `+ Add league`, the display picker and **Log out**. Under 768px the sidebar collapses into a left drawer opened by `≡`.
- **Top bar**: the league name, a `PAST` badge, and live `● SYNCING` / `● SOLVING` badges. The layout polls while either badge is lit. Tabs: Overview · Fairness · Generate for an active league, Overview · Fairness · Backtest for a past one. A Run's Review page highlights Generate; a Backtest's week and fairness pages highlight Backtest.
- **Pages**: a big VT323 `h1`, then `Panel`s in a grid (2 columns from `md`, Generate uses `3fr 2fr`).

## Patterns

- **Panel**: `<Panel title="…">` is a double border in the accent colour, with the title set into the border as `[ TITLE ]` in `--hot`. Use it for every section. Its title is the section's `h2`.
- **Field**: `<Field label="…">` puts a label above the control. The label wraps the control, so the control takes its accessible name. Pass `wide` to span the whole form grid.
- **Messages**: a red `Callout` with `role="alert"` for errors, gray for read-only notes (past league), amber for "do this first" (not synced yet).
- **Irreversible actions** go through an `AlertDialog`: Mark as past, Remove constraint. Name the action in the confirm button ("Yes, mark as past").
- **Forms in dialogs**: Add/Edit constraint opens a `Dialog` that shows only the fields its kind uses. `?edit=<id>` opens it already filled in. A save closes it, because its key changes. An error keeps it open and shows the message inside.
- **Status stamps** on Review: `.stamp-succeeded` green, `.stamp-infeasible` / `.stamp-failed` red, `.stamp-running` blinking. All tilted −4°.
- **Tables**: Radix `Table` with a `<caption>` (it names the table for tests and screen readers). Zero counts are dimmed with `data-zero`, empty schedule cells show `·`, and the current run's row is tinted.
- **Sparklines** (Fairness): every row shares the league-wide rating scale, so lines compare across teams. The full "Start 1500 → W1 …" chain is the SVG's `aria-label` and tooltip.
- **Decoration**: `»` before nav headings, `>` before list items, `▶` on the current league, a blinking `█` cursor (`.cursor`) on empty-ish intro text.

## Waiting (cold Lambda and paused Aurora)

Aurora pauses after 5 idle minutes and takes up to about 30s to resume. `BusyLayer` (`app/busy.tsx`) watches `useNavigation()`, which covers every link and `<Form>`, and escalates:

| After | What happens |
| --- | --- |
| 0–300 ms | Nothing, so fast clicks never flicker. |
| 300 ms | A marching progress bar along the top. Every other part of the page goes `inert`, dialogs in portals included, so nothing can be clicked twice. The pressed submit button blinks with `▮`. |
| 3 s | The **cracktro**: copper bars, a gradient logo, a status line that changes at 0/10/20/30s, a `T+Ns` clock, a sine scroller (`scrollText`, which you can rewrite) and an opt-in **♪ Music** toggle (a Web Audio chiptune, `app/chiptune.ts`, off by default, remembered in the cookie). |
| Gateway timeout | The root `ErrorBoundary` shows a blinking red box with **Retry**. By then the database is usually awake. |

Polling for Sync and Run status (`usePollWhile`) uses the revalidator, not a navigation, so it never triggers the lock.

The login page calls `/warm` when it opens, so Aurora resumes while the password is typed. That route is unauthenticated: anyone who knows the URL can keep the database awake.

## Accessibility rules

- `prefers-reduced-motion` turns off every animation and hides the scroller.
- Keep roles and names stable: the tests find elements by role and label, and the redesign kept them all.
- Glow is about 40% of `currentColor` at 3px. Don't raise it: text must stay sharp.
- Decorative characters live in CSS (`::before`/`::after`) or `aria-hidden` markup, never in labels.
