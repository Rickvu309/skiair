# Changelog

## 0.3.0

- skiair runs on Windows, with the promises it keeps on Linux and macOS: many agents accepting at once lose no accepted look and no stored answer, and no command gives a wrong "same". On Windows a gold lock is held by keeping its file open with no sharing, so Windows itself frees the lock of a process that ended, however it ended, and never lets a second process hold it. See the README's platform note for what differs.
- Stored files are unchanged: gold and answers files are written as before, with `\n` line endings, and a gold or answers file checked out with `\r\n` line endings reads as the same and is not rewritten.
- Paths inside the project are printed with `/` on every system, as git prints them.
- A unit id that holds `\` is a setup error, since it names one gold file on Windows and another on Linux and macOS.
- compare removes git's record of its own scratch checkout by name, on every way out and when clearing a leftover on the next start. It never runs `git worktree prune`, which also drops the record of a user's own worktree whose folder is away, such as on an unplugged drive, and with it commits reachable only from there.
- Gold locks and temporary files live under the root in `.skiair/locks` and `.skiair/tmp`, no longer beside the gold file, so `git add -A` never stages one, and on Windows never fails on a held lock. A lock is named by a digest of its gold file's path. A temporary file is renamed onto the gold file, so `.skiair` must be on the gold's file system; a `.skiair` linked to another drive is refused in one line. A temporary file whose process is gone is removed on a later start.
- 0.3.0 and 0.2.0 lock in different places, so they do not exclude each other: never drive one checkout with both at once.
- A gold or answers file another program holds open is named in the error, which says to run the command again once the program lets it go, not to fix the file. Error messages print paths inside the project relative to it, with `/`, the config file's included.

## 0.2.0

- skiair supports Linux and macOS. On Windows every command prints one line saying skiair does not support Windows yet, and exits 2 (one JSON document under `--json`); installing still works.
- compare limits loading the base commit's config and adapter to `timeoutSeconds`: a base that never finishes loading is an error for the base side, exit 1, and its scratch checkout is removed.
- A look whose `id` is not text, or whose `case` is not text, is a setup error naming the unit and the look, exit 2, instead of a crash.
- compare draws the base in a child process whose current folder is the scratch checkout, so no other command in the same process sees that folder; it leaves the environment and signal handlers alone, and the child removes the checkout however compare ends. A project named through a symlink draws the base commit's own config, and a config outside the repository is refused.
- `null` in a card or the config means the same as leaving the field out. Any other malformed card or config field is a setup error that names the unit and the field, exit 2.
- accept asks every judge every rule, held ones included, and every answer counts toward `minVendors`; a refused held rule is named `held` with only the accept judges' answers. A config that can never pass, such as judges from fewer vendors than `minVendors` or only loop judges, is a setup error at eval and accept before any judge is called.
- eval's last line says how many held questions accept will still ask (`heldForAccept` under `--json`).
- A stored answer records its judge's vendor and `model`, so a judge whose vendor or model changed behind the same id is asked again; answers stored by earlier 0.2 builds are asked again once.
- A lock that names this host and machine id with an earlier boot id is taken over at once.
- A stored answer is keyed by exactly what its judge is shown for that rule: the card's job and context and the rule's id, words and `when`, with whitespace runs read as one space. The brief and the key come from one description, so a change a judge would see asks again and nothing else does. Answers stored by earlier 0.2 builds are asked again once. Reordering a card's rules or measures is not a `card` change.
- compare fails on a look either side cannot draw, naming the look and the error, under `--json` too. The base is drawn with the scratch checkout as the current folder, and a workspace package installed as a copy rather than a link is refused, naming it.
- A judge round is spent only when a judge is called; a setup error found first spends nothing. Judging one unit is one at a time, so two evals at once ask each question once and spend one round. A loop judge is never asked a held rule.
- A gold lock records the boot id, pid namespace and start time on Linux, and is taken over only when its holder is seen gone; a holder skiair cannot check is waited for. An empty or unreadable lock a second old is taken over at once.
- Data that is not plain JSON, such as a Map, Set, Date or class instance, is refused with its path instead of hashing as `{}`, and `__proto__` and `constructor` keys count. Data that refers to itself is refused with the path where the loop closes; data that is only deep is kept.
- `check --changed` passes `reach` every changed path in the repository, relative to its top folder, with both paths of a rename, and checks every unit whose gold file changed. A `reach` that throws or returns anything but known unit ids checks every unit and says why.
- A gold file whose unit is gone is reported `gone` wherever the `gold` globs in the config match (default `skiair/**/*.gold.json`); `check` says to drop it with `accept <id>`, which deletes it, with judges configured or not. Every unit's gold file must match one of the globs, so an adapter whose `goldPath` puts gold elsewhere lists that place, or exits 2. A glob holding `..` is refused. Gold carries a `"skiair": "gold 1"` line, and skiair reports and deletes only files that carry it; a full `check` warns about committed gold outside every glob.
- `draw` runs only on worker threads: a draw that exits its thread, or takes longer than `timeoutSeconds` (default 10), synchronous or not, is an error for its unit that names `timeoutSeconds`.
- Two accepts of one unit at once keep both: gold is written under a lock, merged with the file as it is then, through a temporary file.
- A lock left by a crashed accept is taken over by exactly one waiting agent: only the one agent that claims the stale holding removes it. A lock whose holder skiair cannot check is never taken over; the waiter exits 1 after 30 s naming the lock file.
- Unit ids and gold paths that share a file or leave the root are refused, and a gold file is read only for the unit it names. A gold file with a merge conflict or that is not JSON says so and sends you to the gold file, not the adapter.
- `accept --changed`, and `reach --verify` to find units `reach` misses; a `reach` that gives no list fails it, since every unit counting as reached proves nothing.
- `check` takes `--look` and `--case` too. A `--look` or `--case` that matches nothing exits 2. Cache faults are warnings. A draw that is not deterministic is named. `--json` writes one document for a setup error too. Printed commands quote unit ids.
- The package exports only what an adapter, a judge, a plant or an answer importer needs.
- Each unit has a gold file and at most one answers file beside it, written under the gold file's lock, merged with the file as it is then, through a temporary file and a rename. Judge batches get their own folders outside the project, so two evals of one unit at once lose nothing.
- A look may name a `case`, the same unit drawn with other data. Gold keeps cases under `cases`, and `--case` narrows `draw`, `show` and `accept`.
- A drawing may give `measures` lazily, as numbers or lists of numbers; `outside` applies a measure's limits to every value. The adapter's `measure` function is gone.
- `reach` may be async. `check --changed` says how many of the units `reach` named changed.
- `accept` paints no PNG unless given `--images`, and `show --out` paints only the looks that are not the same as gold.
- Drawings run on worker threads: `--jobs`, and `jobs` in the config.
- `skiair eval` runs a unit's findings, its card's measures and its settled rules, cheapest first, and lists the units ready for judges. A card's rule may name `when` and `settledBy`, and a card a `context`.
- Judges: `judges` and `minVendors` in the config. eval asks only the answers missing from `<unit>.answers.json` beside the gold, keyed by judge, picture and what the judge is shown for the rule, in frozen batches of at most `maxImages`; it checks every answer before storing it, validates the file strictly when reading it, prints every split with each judge's evidence, and one line per judge whose batch failed.
- `accept` is the gate, judges or not: it refuses a finding, a measure outside its limit, missing, not a number or an empty list, and with judges a card with no rules, a no, a split, a pair fewer vendors answered than `minVendors`, or an unanswered pair, unless `--by <name>` overrides it, which is recorded on each look in the gold. It writes the digests the judges judged. Gold records the card's digest, the judge rounds spent, and any weak judge configuration; `check` reports a changed card as `card`. `by` is never taken from git.
- Limits for the loop: one re-ask of refused answers, three judge rounds per gold spent by eval and accept alike, loop judges apart from the gate, held rules (`heldShare`) whose answers and counts eval never shows, and `eval --sample <n> --by <name>`, the person check, which needs a terminal.
- `skiair compare <units...> [--base <ref>]`: changed looks judged blind as pairs, in both orders, with plants taken from both sides, every image through one encoder with its own faint noise; a look is decided only when the judges agree and come from `minVendors` vendors; exit 1 when a look is worse, undecided or not drawn at the base. The base side is read from the cache or drawn in a scratch checkout whose workspace links point at the base commit's own files, removed on exit and on signals.
- The cache is gzipped and bounded by `cacheMegabytes` (default 256), oldest first.

## 0.1.0

- First release: `list`, `draw`, `check`, `show` and `accept`, with data digests, one gold file per unit, a local drawing cache, `--changed` through the adapter's `reach`, and PNG output for adapters that draw images.
