# skiair

skiair gives any coding agent a picture of any unit in seconds, and answers three questions about it: same, good, better. A unit is anything a project draws and names, such as a button, a chart or a slide block; the project's adapter draws it, and skiair digests the drawing, keeps the accepted digest as gold in git, and shows what changed. It is built for the loop where an agent builds something drawn and needs to see and check its own work, after Google's [Skia Gold](https://skia.org/docs/dev/testing/skiagold/).

`check` answers "same" from the drawing's data and findings alone: a change that moves pixels but leaves them alone reads "same". `eval` and `accept` answer "good" with the project's own checks and its judges, and `compare` answers "better".

## Install

```sh
npm install --save-dev skiair     # Node 24 or newer
printf '%s\n' .skiair '*.gold.json.*' '*.answers.json.*' >> .gitignore
```

`.skiair` holds the drawing cache. The other two lines are the lock and temporary files skiair keeps beside a gold or answers file while it writes, so `git add -A` never stages one. `accept` and `eval` print one line naming them, once per run, when git does not ignore them. A write that is killed can leave a file ending in `.tmp` beside the gold; it is safe to delete, and skiair never deletes one itself, because it removes only the temporary it has just written.

### Platforms

skiair runs on Linux, macOS and Windows and keeps the same promises on each: many agents accepting at once lose no accepted look and no stored answer, and no command gives a wrong "same". Gold and answers files are the same text on every system, with `\n` line endings; a file checked out with `\r\n`, as git on Windows may do, reads as the same and is not rewritten. Paths inside the project are printed with `/`, as git prints them, and gold globs always use `/`. A unit id holding `\` is refused everywhere, since it would name one gold file on Windows and another on Linux.

What differs is how a gold lock knows its holder ([the lock rules](#commands)) and how a run can end:

- Linux checks a lock's holder by boot id, machine id, pid namespace and start time; macOS, which gives Node none of these, by host name and pid only.
- On Windows skiair holds a lock by keeping its file open with no sharing until it is done. Windows refuses every other open of the file while the holder lives, so exactly one process holds it, and closes the file when the holder ends, however it ends, so the next waiter takes it at once. A live holder, however slow, is never taken over. A lock written by skiair on Linux or macOS on the same checkout, such as from WSL, is waited on, never taken over.
- On Windows a file another program holds open, such as an editor, an indexer or antivirus, can block a write for a moment. skiair tries again for up to 10 s, then fails the command for that unit, naming the file; it never prints "accepted" for a look it did not write.
- Windows has no SIGTERM or SIGHUP to send: `process.kill` with any signal, `taskkill /F` and Task Manager end a process at once, as SIGKILL does on Linux. A process ended at any moment leaves each gold and answers file whole, either as it was or as written, and its locks free. compare's child runs detached from compare on Windows, since Windows would otherwise end it together with compare: however compare ends (Ctrl-C, Ctrl-Break, closing the console, or ended at once), the child sees it go and removes the scratch checkout. If the child is killed as well, the checkout can stay in the system's temporary folder, and the next compare clears it only when git had finished recording it; a folder named `skiair-base-…` left there is safe to delete. When the child is ended, compare removes the checkout after the child exits, since Windows cannot remove a folder a process still works in; when both are ended at once, the next compare removes it. A compare ended just after it removed a checkout's folder can leave git's record of it, which `git worktree list` shows as prunable and the next compare clears.

## Quick start

[examples/shapes](examples/shapes) is a project with three components in two looks each. Each unit is a JSON file under `units/`, and the adapter draws it as data and as a PNG. From a clone of this repository, run `npm install && npm run build`, copy the example to a folder of its own, since the tests copy theirs from `examples/shapes` and expect it unchanged, and use `node <clone>/bin/skiair.js` for `skiair`.

```sh
cp -r examples/shapes ~/shapes && cd ~/shapes
skiair list                        # 3 units, 6 drawings
skiair check                       # all 6 are new: exit 1
skiair accept --all                # write skiair/shapes/*.gold.json; "by": "no judge", since the example has no judges
skiair check                       # all same as gold: exit 0
# change "#3b82f6" to "#60a5fa" in units/button.json
skiair check                       # changed  shapes/button  dark: exit 1
skiair show shapes/button          # fill: "#3b82f6" -> "#60a5fa"
skiair show shapes/button --out out  # out/shapes/button/dark.after.png, the changed look only
skiair accept shapes/button        # the new fill is gold
```

## The adapter

A project writes one config at its root, `skiair.config.mjs`, `.js` or `.ts`, whose default export is `{ adapter }`:

```ts
import type { Config } from "skiair"
import { adapter } from "./adapter.ts"

export default { adapter, concurrency: 8 } satisfies Config
```

`jobs` sets how many threads draw (see [Speed](#speed)), `concurrency` how many drawings each thread has in flight for an adapter whose `draw` waits on something (default 8), `timeoutSeconds` how long one drawing may take before it is reported as an error (default 10), `cacheMegabytes` the size of the drawing cache (default 256), `gold` the globs, relative to the root, where gold files may live (default `["skiair/**/*.gold.json"]`), and `findings` whether a look's findings are kept in its gold (`"gold"`, the default) or refused (`"refuse"`).

`commands` gives the words skiair's hints use for a command, when the project runs skiair through its own scripts: `commands: { accept: "pnpm skiair:accept", show: "pnpm skiair:show" }` makes every hint that would say `skiair accept …` say `pnpm skiair:accept …`. The key `skiair` sets the words for every other command, such as `"pnpm exec skiair"`.

The adapter is data and plain functions:

```ts
type Unit = { id: string; kind?: string; tags?: string[] }
type Look = { id: string; case?: string } // case: the same unit with other data, such as a chart's "stacked" sample
type Finding = { code: string; message: string; at?: string }
type Value = number | number[]
type Measures = Record<string, Value>
type Places = { layers?: string[]; texts?: string[] }
type Drawing = {
  data: unknown
  findings?: Finding[]
  image?: () => Promise<Uint8Array>
  measures?: () => Measures | Promise<Measures> // read from 0.2
  checked?: string[] // the finding codes this drawing checked, found or not; read from 0.4
  places?: () => Places | Promise<Places> // layer names and texts a judge's place is checked against; read from 0.4
  reads?: string[] // every file the drawing depends on, relative to the root; read from 0.4
}

type Adapter = {
  units: () => Unit[] | Promise<Unit[]>
  looks: (unit: Unit) => Look[] // one entry per drawing: each look, and each look in each case
  draw: (unit: Unit, look: Look) => Drawing | Promise<Drawing>
  goldPath?: (unit: Unit) => string // relative to the root; default skiair/<unit id>.gold.json
  card?: (unit: Unit) => Card | undefined // read from 0.2
  reach?: (files: string[]) => string[] | undefined | Promise<string[] | undefined> // unit ids a change touches; see check --changed
}
```

- `data` must be plain JSON and the same for the same input: objects, arrays, strings, finite numbers, booleans and null. skiair sorts its keys and hashes it with sha256, so key order and whitespace never change a digest, and every key counts, `__proto__` and `constructor` included. Anything else is refused with the path where it sits, so the look is an error rather than a wrong "same": NaN, Infinity, functions, bigints, and objects that are not plain, such as a Map, Set, Date, typed array, Error or class instance. Convert them first, for example a Map with `Object.fromEntries`.
- `draw` must give the same data for the same unit and look. When a look differs from gold, and on `accept`, skiair draws a few looks a second time and warns when two draws of one look differ, since then every answer about that unit is noise.
- A look is a style, a format or both, named by `id`. A `case` is a third axis: the same unit drawn with other data. Leave it out when a unit has one sample. `--look` and `--case` each narrow `draw`, `show` and `accept`, and together they name one drawing.
- `image` returns a PNG and is called only for `draw --out`, `show --out` (only for the looks that are not the same as gold) and `accept --images`.
- `measures` are numbers a unit's card sets limits on. A measure is one number or a list, such as one gap per bar. A limit applies to every value of a list: the measure passes when every value is within `min` and `max`. A measure the card limits fails when it is missing, is not a finite number (NaN, text, null) or is an empty list. `outside(measure, value)` returns the indexes of numbers that break it. `measures` is called only when asked, from what `draw` already built, so nothing is drawn twice.
- `findings` are the project's own exact checks, such as text overflowing its box. They are part of a look: `draw` prints them, `accept` records them in the gold with the look, `check` reports a look whose findings differ from its gold's as `changed`, even when its data is the same, and `show` prints the gold's findings and the drawing's. A project that wants none at all sets `findings: "refuse"` in its config, and then `accept` refuses a unit with any finding, as 0.3 did.
- `checked` lists the finding codes the drawing ran, whether or not it found anything. A card rule can be settled by a finding only on drawings that list its code (see [Eval](#eval)).
- `places` gives the names of the drawing's layers and the texts it shows. skiair calls it only when judges answer, to check where a judge says a fault is (see [When judges disagree](#when-judges-disagree)). Without it, a place is taken as the judge gives it.
- `reads` lists every file the drawing depends on, code included, relative to the root. `draw` prints it, and skiair keeps it per unit in `.skiair/reads` after each draw of all of a unit's looks, so `check --changed` can reach exactly the units that read a changed file. Leave it out when the adapter cannot say; `reach` answers instead.
- A look's `id` is text that is not empty, and its `case` is text or left out; anything else is a setup error naming the unit and the look, exit 2.
- A unit whose `draw` throws, never returns within `timeoutSeconds`, or ends its thread (with `process.exit`, say) is reported as an error, and the command exits 1. The other units are still drawn.
- `draw` runs only on worker threads, never on the main thread. Units and looks cross into those threads, so they must be plain data; a unit holding a function is an error for that unit. Each thread imports the config itself; keep module-level work in the adapter cheap, and leave what only `reach` needs until `reach` runs.
- Unit ids and `goldPath` must give each unit its own gold file inside the root, matching one of the `gold` globs; an adapter with a `goldPath` elsewhere lists that place, such as `gold: ["src/*/__gold__/*.json"]`, and a gold file outside every glob exits 2. Ids that name one file, such as `x/./y` and `x/y`, that leave the root, such as `../x`, or that hold `\`, are refused.

`skiair` exports these types, `defineAdapter` and `defineConfig` for typing a `.js` file, `outside` for measures, `digest` and `canonical` to compute the digest skiair keeps for some data, and `runCli` to run a command from code. For judges and plants it exports the card, rule, fault, place, judge and pair types, `defaultFaults`, `defaultPlants`, and `decodePng` and `encodePng` for a plant's damage: `decodePng(bytes)` returns `{ width, height, rgba }`, with `rgba` one byte per channel, four per pixel, row by row, and reads 8-bit PNGs that are not interlaced; `encodePng` takes the same shape. For a script that imports earlier answers it exports `ruleKey`, `saveAnswers` and `pairState`. Nothing else is part of its interface.

`runCli(args, io, { cwd })` runs a command in your process. Commands run at the same moment in one process each give the answer they give alone: no command changes the current folder, the environment or the signal handlers, and each starts and stops its own worker threads, timers and child processes; compare draws the base in a child process of its own. Two commands judging one unit take turns, as two processes do. `cwd` says where to find the project; drawings run on worker threads, which share your process's current folder, so an adapter that reads by a relative path needs the process started in the project, or should read by `import.meta.url`. Two limits remain. Node keeps the first version of a module it loads, so one process uses the config and adapter as they were when it first loaded them: after editing either, run skiair in a new process, as the CLI does each time. And a command that waits for another process's gold lock holds the whole process's main thread for up to 30 s, so commands beside it are slower, not wrong.

### TypeScript configs

skiair loads its config with `import()`, so a `.ts` config or adapter runs through Node's own type stripping, which Node 24 does without a flag. Write erasable TypeScript only: no `enum`, no `namespace`, no constructor parameter properties. Import other `.ts` files with their `.ts` extension, and import types from other modules with `import type`. Node never strips files under `node_modules`. If your adapter needs more than that, compile it and point a `skiair.config.mjs` at the compiled file. When a config fails to load, skiair prints Node's error and this rule.

## Commands

```sh
skiair list                              # units, their kind and looks
skiair draw <units...> [--look l] [--out dir]  # digest and findings; --out writes <unit>/<look>.json and .png
skiair check [units...] [--look l] [--case c]  # compare every drawing with its gold
skiair check --changed [--base ref]      # only the units reach names for the files changed since ref (default HEAD)
skiair show <unit> [--look l] [--case c] [--out dir]  # each changed path, old and new value; --out writes before and after PNGs
skiair accept <units...> [--look l] [--case c]       # the gate: findings, measures, then judges; what passes becomes gold
skiair accept --changed [--base ref]     # only what check --changed names
skiair accept --all [--images]           # every unit; --images caches PNGs for show --out
skiair accept <units...> --by <name>     # a person accepts what the gate refused; recorded in the gold
skiair reach --verify [--base ref]       # draw every unit and name each one that changed but reach left out
skiair eval <units...> | --changed       # good? findings, then the card's measures, then the loop judges
skiair eval <units...> --reask-notes     # ask the judges again each objection that is a note, such as one stored before 0.4
skiair eval --sample <n> --by <name>     # a person at a terminal answers n stored questions; how often each judge agreed
skiair compare <units...> [--base ref]   # better? each changed look against ref, judged blind in both orders
```

Units are ids or globs, such as `shapes/*`; an argument that is exactly a unit's id names that unit only, even when it looks like a glob. A `--look` or `--case` that matches no drawing exits 2 and names the looks there are. Every command takes `--json`, `--root <dir>` and `--config <file>`, and every command that draws takes `--jobs <n>`. Exit 0 means nothing to do, 1 means something to act on (a changed, new or gone look, a changed card, a refusal, or an adapter error), and 2 means a usage or setup error, printed as one line, and under `--json` as one JSON document `{ "error": "…" }` on stdout. Every failure names the command that acts on it.

`check` reports each look as `same`, `changed` (gold differs, in its data or its findings; a look whose data is the same and whose findings differ says `findings only, data same as gold`), `new` (no gold yet), `gone` (gold for a look the adapter no longer draws, dropped on the next `accept`) or `error`, and a unit whose card changed since its gold as `card`. A gold file whose unit `units()` no longer lists is `gone` too; `accept --all` keeps it and says so, and `accept <that id>` deletes it, with judges configured or not. skiair finds such files wherever the `gold` globs match, and treats a file as gold only when it carries skiair's `"skiair": "gold 1"` line, so a data file a broad glob matches is never reported or deleted. A glob holding `..` is refused. A full `check` also asks git for committed gold outside every glob, such as gold left where an earlier glob list pointed, and warns about it.

`--changed` asks git for every file changed in the repository since the merge base with `--base`, plus untracked files, and passes them to `reach` as paths relative to the repository's top folder, which is not the skiair root when the root is a subfolder. A renamed file is passed under its old and its new path. `reach` returns the ids of the units those files can change, and a unit whose gold file changed is checked whatever `reach` says. When `reach` is missing, throws, returns `undefined`, anything but a list of ids, or an id that is no unit, every unit is checked, and `check` says why. Otherwise it says how sharp `reach` was: `reach named 245 units; 6 of them changed`. The default base is `HEAD`, which compares the working tree with the last commit: right after a commit it reports `no unit reached by 0 changed files`, so pass `--base HEAD~1`, or `--base main` for a whole branch. A `--changed` that reaches no unit starts no worker thread.

When the adapter's drawings give `reads`, they add to `reach` and never take from it. A changed file some drawing read reaches the units whose drawings read it, and so does a read file whose content changed since that unit was last drawn, such as after switching branches. When `reach` gives a list for the changed files, every unit it names is checked too, so a `reads` list that leaves out a file drops no unit `reach` names. When `reach` gives no list, `--changed` is exact for every unit skiair has drawn in full in this checkout: a file no record holds goes to `reach`, and so does every file for a unit with no record yet. `check` then says `reads named 4 units, reach named 2 more; 1 of them changed`. The record is kept in `.skiair/reads`, one small file per unit, written after a draw of all of a unit's looks and dropped when a read file changed while it drew.

An adapter author runs `skiair reach --verify` after writing or changing `reach`, with some change in the working tree: it draws every unit, compares the units that changed with the ones `reach` named for the same files, names each one it missed, and exits 1 when there is one.

Several agents often share one checkout. Each accepts its own work by naming its units, or with `accept --changed` when every change in the checkout is its own and committed, not with `accept --all`, which accepts every other agent's changes too. `check` suggests `accept --changed` or `accept --all` only when the checkout has no change that is not committed; otherwise it names the units and says why. Two accepts at once are safe: each takes a lock on a unit's gold file, reads it again inside the lock, and writes it through a temporary file, so neither loses the other's looks. A lock and a temporary file live beside the gold file they protect, so every route to that file, such as a gold folder linked between checkouts or another `--root`, meets the same lock. Ignore them in git with the two lines in [Install](#install). A lock names the host and process that hold it and, on Linux, the boot id, the machine id, the process's pid namespace and its start time. A lock is taken over only when skiair can see that its holder is gone: on Linux, a lock that names this host and this machine's id (`/etc/machine-id`) with another boot id, from before a reboot, is taken over at once; otherwise same host name, boot id and pid namespace, and no process with that pid and start time; on macOS and other systems, which give no boot id or start time to Node, same host name and no process with that pid; on Windows, where skiair holds the lock file open with no sharing, any lock no process holds open (see [Platforms](#platforms)). A holder skiair cannot check, such as one on another host, or in another container or pid namespace, is never taken over: the waiter waits 30 s for each lock it needs, then exits 1 naming the lock file to delete once nothing runs there. An accept takes two locks on a unit, one for judging and one for gold, so it can wait longer than 30 s in all. Locks are written whole, so an empty or unreadable lock file a second old is taken over at once; a lock in an earlier 0.2 build's format is waited on.

## Gold

Each unit has two files at most, both in git: its gold file and, once judges have answered, its answers file beside it (`skiair/shapes/button.answers.json`). Gold holds digests only:

```json
{
  "skiair": "gold 1",
  "unit": "shapes/button",
  "card": "sha256:3ae7ab09…",
  "rounds": 2,
  "round": 5,
  "looks": {
    "dark": { "data": "sha256:39c441e3…", "by": "judges", "at": "2026-12-07" },
    "light": {
      "data": "sha256:2449fc75…",
      "by": "Ana",
      "at": "2026-12-07",
      "findings": [{ "code": "overflow", "message": "label needs 119px, the box gives 112px", "at": "label" }],
      "overrode": [{ "reason": "no", "look": "light", "detail": "label-reads: cheap (acme) yes, gate (globex) no: clipped at text \"Save changes\"" }]
    }
  }
}
```

- `skiair` marks a file skiair wrote. skiair reads, reports and deletes only files that carry it.
- `data` is the digest accepted. When judges took part, it is the digest they judged: a drawing that changes while they judge is never written in its place, and `check` reports it as changed.
- `findings` are the look's findings when it was accepted. `check` reports a look whose findings differ from these as `changed`, and `show` prints both lists.
- `by` is `judges` when the judges passed the look, `no judge` when nothing was judged (the project has no judges, or the unit no card), or the name `--by` gave. It is never taken from git. `overrode` lists what a person's `--by` overrode on that look.
- `card` is a digest of the card the unit was accepted on: its job, context, rule ids, words, `when` and `settledBy`, and its measures' ids and limits. When the card changes, `check` reports the unit as `card` and exits 1; `accept` judges every look against the new card, and refuses an accept narrowed by `--look` or `--case` until then.
- `rounds` is how many judge rounds were spent since the previous gold, and `round` the answers file's round count when it was accepted.
- `warnings` records a judge configuration that weakens the gate (see [The gate](#the-gate-and-its-limits)).

A unit with cases keeps them under `cases`, by case and then look, so a person reads one sample at a time. Looks with no case stay in `looks`. Keys are written in a fixed order with a trailing newline, and a look whose digest is unchanged keeps its `by` and `at`, so `accept --all` with nothing changed writes no file. One file per unit means two agents collide only when they change the same unit.

Every drawing skiair sees is kept in `.skiair/cache` under the root, gzipped and keyed by digest; add `.skiair` to `.gitignore`. The cache follows `--root`, so `show` run with another root does not find the gold drawings cached under the first. A cache file that cannot be read or does not match its digest is removed with a warning, and a cache that cannot be written is a warning; neither changes an answer. `show` diffs the gold drawing from the cache. When the cache does not have it, `show` says to check out the commit that accepted it and run `skiair draw <unit>`. `accept --images` and `draw --out` keep PNGs there too, so `show --out` can write the before image.

The cache stays under `cacheMegabytes` (default 256). A drawing seen again is marked fresh, and after a run that adds to the cache, the oldest files go first until it fits, except the gold and new drawing of each look that changed, which `show` needs. Gzip makes drawings small enough that a large project keeps every gold drawing: AirDesign's 11,730 drawings take 15 MB.

## Eval

`skiair eval <units...> [--changed] [--look l] [--case c]` asks whether a unit is good, cheapest first, and stops a unit at the first stage it fails:

1. The drawing's `findings`: a finding its gold does not hold fails, and one the gold holds is listed and passes. With `findings: "refuse"` every finding fails.
2. The card's measures against their limits. A list fails when any value is outside, and eval names which, as `corners[3] = 12 px, above the limit max 10`. A measure the drawing does not return, one that is not a finite number, and an empty list fail.
3. Rules with `settledBy`, which a measure or a finding answers, so they are never asked of a judge.

A card says what good means for one unit:

```ts
type Rule = { id: string; rule: string; when?: string; settledBy?: string }
type Card = { job: string; context?: string; rules: Rule[]; measures: Measure[]; faults?: FaultKind[] }
type FaultKind = { kind: string; what: string } // a fault kind this card adds to skiair's list
type Measure = { id: string; what: string; min?: number; max?: number; unit?: string }
```

`rule` is the question a judge answers yes or no. `when` names the only case where "not applicable" is a valid answer; name something the picture shows, such as "the page around the button is dark", since judges see only the picture, the job and the rules. `settledBy` names a measure on the same card, or a finding as `finding:<code>`, such as `finding:low-contrast` for a contrast rule when the project already computes contrast. A rule settled by a finding is answered by the findings stage on every drawing whose `checked` lists that code, and is never asked of a judge; a drawing that does not list it fails the measures stage, naming the finding, since nothing would answer the rule. A unit with no card is listed as such and is not an error. Units that pass every stage are listed as ready for judges, with the count of rules still to ask.

### Judges

A rule that no measure settles is asked of judges the project lists in its config. skiair bundles no model client: a judge is a function.

```ts
type Ask = { image: string; rule: string; question: string; when?: string } // rule is the rule's id; image a file in images/ without .png
type Place = { layer: string } | { text: string } | { region: string }
type Answer = { answer: "yes" | "no" | "n/a"; evidence: string; fault?: { kind: string; at: Place } } // fault only with no
type PairAsk = { pair: string; left: string; right: string; question: string } // left and right are files in images/ without .png
type Pick = { pick: "left" | "right" | "same"; evidence: string }
type Judge = {
  id: string // names its answers, so letters, digits, dots, dashes and underscores, not starting with "person."
  vendor: string
  model?: string // declare it: a changed model is asked again
  maxImages?: number // default 30
  loop?: boolean // eval asks only loop judges when any judge is marked
  run: (batch: { dir: string; brief: string; asks: Ask[] }) => Promise<Record<string, Record<string, Answer>>> // { image: { rule id: answer } }
  compare?: (batch: { dir: string; brief: string; pairs: PairAsk[] }) => Promise<Record<string, Pick>> // { pair: pick }, for skiair compare
}

export default { adapter, judges: [opus, gpt], minVendors: 2 } satisfies Config
```

For each judge, eval looks up what is missing and asks only that, in parallel across judges. A batch is a folder in the system's temporary folder, outside the project, removed when the judge returns: the images as `images/image-1.png` to `image-9.png`, or `image-01.png` and so on when a batch holds ten or more, names that say nothing about the unit or look; a `brief.md` that opens with the number of answers expected; and `asks.json`, the list of `Ask`. A batch holds at most `maxImages` images, and one unit's looks stay together unless the unit alone has more.

Every answer is checked before it is stored: every ask answered, only yes, no or n/a, n/a only on a rule with `when`, evidence of at least five words, and no evidence repeated word for word across images. The images' hashes are checked again after the judge returns. A refused answer is asked again once, alone; the rest of the batch is kept. A judge that throws or still fails a check stores nothing from that batch, and eval prints one line per judge with the number of problems and the first; `--json` lists them all.

Answers for every judge, and every person who answered, live in the unit's answers file. Each answer is keyed by the judge's id, vendor and `model`, the picture's data digest, and a digest of the rule's id, its words, its `when` and the card's `job`: adding a rule asks only that rule, a change in one look asks only that look, two rules with the same words never share an answer, a renamed rule is asked again, and a new job asks every rule again, and a judge whose vendor or model changed behind the same id is asked again. A judge should declare its `model`: without one, skiair cannot tell a new model from the old. A second eval with nothing changed calls no judge and writes no file. The file is written as gold is: under the gold file's lock, merged with the file as it is then, through a temporary file and a rename, so two agents running eval or accept on one unit keep both. accept drops answers for rules no longer on the card and, when it drew every look of the unit, for pictures neither in the gold nor drawn now; it does so under the lock eval and accept judge under, so it never drops answers another agent is judging, and an accept keeps the answers it relied on. It is checked strictly when read: anything skiair would not write, a merge conflict included, is a setup error that names the file. A well-formed answer written by hand cannot be told from a judge's; see [What the limits promise](#what-the-limits-promise).

eval then prints, per unit and look, how many rules pass, by the rule in [When judges disagree](#when-judges-disagree). Agreement from fewer vendors than `minVendors` is provisional: eval exits 0 on it, since a single loop judge always gives provisional answers, but says it is not a pass yet and which judges accept will still ask. When some rules are held, eval's last line says how many held questions accept will still ask, and `--json` gives the count as `heldForAccept`. eval exits 1 on a failed stage, a blocking no, an unanswered pair, a failed batch or spent rounds; a note never makes it fail.

[examples/airdesign-verdicts](examples/airdesign-verdicts/import.mjs) imports one project's earlier verdict files into this store.

### When judges disagree

eval and accept tally each pair of a picture and a rule:

1. "yes" and "n/a" agree. Both say nothing is wrong, so a pair can fail only on a "no".
2. A "no" blocks only when it names a fault and says where. The kind is one of skiair's list, or one the card adds in `faults`:
   - `clipped`: text cut off by its box or by the edge of the picture
   - `overlap`: text that overlaps other text or a shape
   - `outside`: a label outside the box or shape it belongs to
   - `collision`: two elements that collide or cover each other
   - `low-contrast`: text or a mark below 4.5:1 contrast against what is behind it, or 3:1 for large text
   - `misaligned`: elements meant to line up that are off by a visible, measurable amount
   - `missing`: an element the data or the job asks for that is not drawn

   The place is a layer's name (`{ "layer": "label" }`), a label's words as the picture shows them (`{ "text": "Save changes" }`), or one of nine regions of the picture (`{ "region": "top left" }`; the others are top, top right, left, middle, right, bottom left, bottom and bottom right). When the drawing gives `places`, skiair checks the place against it: a layer must be one of its layers, quoted words must appear in one of its texts, and the words a `missing` fault names must not be one of them. A "no" with no kind from the list, no place, or a place that names nothing in the drawing is stored as a note, with the reason. A note is printed by `eval` and `show` and never blocks.
3. One blocking "no" from one judge blocks the pair, whatever the other judges said.
4. Otherwise the pair passes when the judges who answered come from at least `minVendors` vendors. A judge whose "no" became a note has answered.
5. A rule a cheap check already answers, through `settledBy`, is never put to a judge.

Nothing is hidden. eval prints every pair where the judges differ: each judge's answer, its fault or the reason its "no" is a note, and its evidence, with "yes" and "n/a" that agree on one line. accept names every blocking no and counts the notes it passed, and how many of them were stored before 0.4.0. `--json` gives every answer.

The brief tells each judge this: a "no" needs the kind and the place, and a preference, a choice a designer could make either way, is a note. Why the rule is this one: in one real project's 402 pairs where judges split, 286 were "n/a" against "yes". Of the 116 with a "no", the objection was right 6 times, all one checkable fault, a missing label. The rest were taste, or claims the picture contradicts. One objection of the checkable kind was enough to find the real fault, and the looser kinds found none.

Three worked examples, on the button of [examples/shapes](examples/shapes) with two judges, `cheap` from acme and `gate` from globex, and `heldShare: 0`:

**A blocking no.** `gate` answers the rule `label-reads` on the light look with

```json
{ "answer": "no", "evidence": "the last letters run past the right edge of the fill", "fault": { "kind": "clipped", "at": { "text": "Save changes" } } }
```

`clipped` is on the list and the drawing shows the text "Save changes", so the answer is stored with its fault, and accept refuses:

```
refused  shapes/button  no  light  label-reads: cheap (acme) yes, gate (globex) no: clipped at text "Save changes"; "the last letters run past the right edge of the fill"
```

**A note.** `gate` answers `main-action` with `{ "answer": "no", "evidence": "a darker blue would read as more urgent than this" }`. It names no fault, so it is stored with `"note": "names no fault kind and place"`, eval prints it, and accept passes the unit:

```
shapes/button  light  3 rules: 3 pass
  note  main-action
    cheap (acme)  yes  the fill is the strongest color on the page
    gate (globex)  no, a note: names no fault kind and place  a darker blue would read as more urgent than this
judged  shapes/button  every rule passed with 2 vendors or more; 2 objections kept as notes: skiair eval shapes/button
```

`{ "kind": "overlap", "at": { "layer": "header" } }` is a note too when the drawing has no layer named header, and so is a kind that is not on the list.

**A pair settled by a finding.** The card holds `{ "id": "label-contrast", "rule": "Does the label reach 4.5:1 against the fill?", "settledBy": "finding:low-contrast" }`, and the adapter computes contrast itself and returns `checked: ["low-contrast"]` with each drawing. No judge is asked `label-contrast`. A drawing with no `low-contrast` finding passes it; a drawing with one stops at the findings stage, or passes when its gold already holds that finding.

#### Answers stored by 0.3

They keep working, and an upgrade deletes nothing. Their "yes" and "n/a" answers are reused as they are: the 0.4 brief asks the same questions and only asks more of a "no". A stored "no" has no fault kind, so it reads as a note (`answered before 0.4.0, with no fault kind`) and no longer blocks. eval and accept say how many there are and how to have them judged again, `skiair eval <units> --reask-notes`, which asks only the pairs that hold a note and spends one judge round, as any ask does. An upgrade alone calls no judge and spends no round. A card that adds `faults` changes what its judges are shown, so its rules are asked again.

### The gate and its limits

`accept` is the gate, whatever the config. It draws each unit once and refuses a unit with a measure outside its limit, missing, not a number or an empty list. It records each look's findings in the gold, and refuses a finding whose code a card rule's `settledBy` names, unless the gold already holds it; with `findings: "refuse"` it refuses a unit with any finding instead. With judges configured it also refuses a card with no rules, then asks every judge, loop judges included, every rule still missing, and refuses a blocking no, a pair fewer than `minVendors` vendors answered, or an unanswered pair, naming each (see [When judges disagree](#when-judges-disagree)). With no judges it accepts what passes the measures. A unit with no card is accepted with its findings, and accept says no judgment was made. What passes becomes gold, as the digests that were drawn and judged, with their findings.

`accept --by <name>` accepts anyway as the person who decides, and records what it overrode on each look in the gold. `--by` with no name, or the names `judges` and `no judge`, are usage errors.

A judge may be a loop judge (`loop: true`). eval asks only loop judges when any is marked; accept asks every judge, and a pass needs `minVendors` vendors among them. One loop judge and one accept judge from two vendors is enough. A config that can never pass, such as judges from fewer vendors than `minVendors`, or every judge marked `loop: true`, is a setup error at eval and accept, before any judge is called or any round spent. When no judge is marked, every judge eval asks in the loop is also an accept judge; when `minVendors` is 1, one vendor passes a rule. Either way accept prints a one-line warning every time and records it in the gold's `warnings`.

- Rounds: each unit gets three judge rounds per gold, counted as the answers file's `round` less the gold's `round`. Every eval or accept that calls a judge for the unit spends one, a round whose judge threw or whose batch was refused included, and says so; a setup error found before the first judge call, such as an image that is not a PNG, spends nothing. Judging a unit is one at a time: a second eval or accept of the same unit waits for the first, then finds its answers stored and asks only what is still missing, so two agents at once ask each question once and spend one round. When they are spent, eval and accept call no judge and exit 1: a person decides with `accept --by <name>`. Reformatting the gold changes nothing, and an answers file with fewer rounds than its gold records, such as one deleted after the gold, is a setup error.
- Held rules: a share of each card's asked rules (`heldShare`, default 0.2, picked by a hash of the rule id) is held. eval never asks one, never shows a judge's answer to one, and never counts held rules passing or failing. accept asks every judge every rule, held ones included, and every answer counts toward `minVendors`; what stays hidden is what is printed. A refused accept names a held rule that failed as `held`, with only the accept judges' answers, never a loop judge's, and that accept spends a round. Answers to held rules are stored like any other, so an agent that reads the answers file can read them; anyone can also compute which rules are held from the card. Holding keeps the answers out of what eval and accept print, not out of the repository.
- The person check: `skiair eval --sample <n> --by <name> [--seed s]` shows a person n stored questions with their pictures and no judge's answer, stores the answers in the answers file under `person.<name>`, and prints how often each judge agreed. It needs a person at a terminal: with stdin piped it exits 2 at once.

### Compare

`skiair compare <units...> [--base <ref>] [--seed s]` asks whether the working tree is better than `--base` (default `HEAD`). A look whose data digest is equal on both sides is "same" and never sent. Each changed look becomes a pair of images, the new one on a random side, and every judge with a `compare` function sees each pair twice, sides swapped, in separate batches. A vote counts only when it holds in both orders. compare needs judges from `minVendors` vendors, as accept does.

Each batch carries plants: a picture next to a damaged copy (a shifted band, a crop, a hue change; `plants` in the config replaces them), taken from the base and the new side in turn. Every image in a batch, planted or real, is decoded and written again by skiair's own encoder with a faint noise of its own (each channel moved by at most 1), so no byte pattern marks a plant or a side and no image is a copy of another. The batch is a folder in the system's temporary folder, outside the project: images named `pair-1-left.png` and so on, a `brief.md` and `pairs.json`, the list of `PairAsk`. Which side is new and which pairs are plants stays in skiair. A judge that misses a plant runs that batch once more with a new seed, and is dropped from it if it misses again. Plants catch a judge that answers without looking, such as one that always says same, always picks one side, or finds the base by its bytes; a judge that sees the damage but favours one version on real pairs passes them, which is what the two orders and the vendor rule are for.

A look is `better`, `worse` or `same` only when every judge whose vote held in both orders agrees and those judges come from at least `minVendors` vendors; any disagreement leaves it `undecided`. compare prints one line per look with the votes and the evidence, each judge's score on the plants, and a total. It exits 1 when any look is worse, undecided, or could not be drawn at the base. compare reads 8-bit PNGs; any other image is a setup error naming the unit.

The base side comes from the gold files at `--base`: when a look's base image is in `.skiair/cache`, it is read from there. Otherwise skiair checks out the base commit in a scratch `git worktree` in the system's temporary folder, loads the config at the same path there (pass the same `--config` you use today), and draws only the missing looks. A base config or adapter that does not finish loading within `timeoutSeconds` (today's) is an error for the base side, and compare exits 1. The scratch checkout has no `node_modules` of its own, so skiair builds one from today's: a link that points into the project, such as a workspace package, points at the scratch checkout's own copy, so the base commit's code is drawn; everything else is today's installed package. A workspace package installed as a copy rather than a link (pnpm's injected dependencies, npm's `install-links`) is refused, naming the package, since its base code cannot be told apart from today's. skiair cannot see a copy it has no name for: a workspace package bundled or vendored into another package, or built output outside git, is drawn as installed today. The base is drawn in a child process whose current folder is the scratch checkout, so an adapter that reads by a relative path, `process.cwd()` or `import.meta.url` reads the base commit's files, and nothing else in your process sees that folder. A look that cannot be drawn on either side is an error naming the look and the reason, never "new" or "same", and compare exits 1. The child removes the checkout when it ends, when it gets Ctrl-C, SIGTERM or SIGHUP, and when compare ends in any way, SIGKILL included; a checkout left when the child itself was killed is removed on the next start. compare marks each scratch checkout in its git record when it makes it, and clears a leftover only when it carries that mark, so a worktree of yours whose folder is named like one is never touched. [Platforms](#platforms) says how this works on Windows.

`examples/judges/agent-cli.ts` is a judge that calls `claude -p`, `codex exec` or `agy -p`; skiair itself calls no model.

## What the limits promise

skiair cannot stop an agent that can write files in the repository, and does not pretend to. It promises two things. On honest inputs its own logic never gives a wrong pass or a wrong "same". And every way round a limit leaves a mark in a file git tracks, which `check` reports or `eval` and `accept` refuse: a card changed after its gold shows as `card`, an override as `by` and `overrode` on each look, spent rounds in the gold's `rounds`, and answers deleted after a gold are refused. Read the diff under `skiair/` before you merge: a hand-written answer, round count or gold file looks exactly like one skiair wrote. Two marks are weaker. Before a unit's first gold nothing about it is in git, so deleting its answers file starts its round count again. And committed gold outside the `gold` globs is only warned about, not reported as `gone`.

## Speed

skiair draws on worker threads. Each thread imports the config itself, and they start while the main thread loads it, so a small check costs about one config load plus its drawings spread over the threads. The default is one thread per 16 drawings, at most 12; `--jobs` never starts more threads than there are drawings or cores, and `--jobs 1` draws on one worker thread. Each thread holds its own copy of the adapter, and past 12 threads a real adapter ran no faster.

Measured on Linux x64, Node 24, 48 cores shared with other work:

- `check` on 3,000 drawings of 22 KB each ([examples/synthetic](examples/synthetic)) takes 0.51 to 0.59 s at load 6. Most of it is copying each drawing into key order and hashing 68 MB on the threads.
- `eval`'s cheap stages on 300 units with cards of seven rules and two measures take 0.38 to 0.40 s.
- AirDesign's adapter, 11,730 drawings at about 12 ms each: `check` takes 132 s at `--jobs 1` and 22 to 31 s at the default, depending on the machine's load. One block in all its looks (120 drawings) takes 1.5 s.

## Not yet

- Pixel digests in gold.
