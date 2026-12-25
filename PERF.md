# Performance log

Most entries below are emitted by `node scripts/perf-report.mjs <label>`: one
command that measures pack/bundle sizes (raw + gzip), per-component disk
usage, the live plugin process (PID attributed by command line, never by
process name; Discord also runs a `plugin.js` under node.exe), and the
parse-path microbenchmark against the **live** HWiNFO mapping
(`scripts/bench-parse.ts`, 1,000 iterations). The exceptions name their
harness inline: the every-sensor load test (`npm run e2e:load`), the
sparkline ring bench, the externally sampled soaks
(`scripts/soak-monitor.mjs`), and a few hand-run measurements described
where they appear.

Metric notes:

- **tick** = one production poll: mutex acquire + native region copy +
  decode to `SensorSnapshot`. `raw copy` is the copy alone, so
  `tick − raw copy` ≈ pure parse cost.
- **alloc/tick** = sum of positive `heapUsed` deltas per iteration (allocation
  rate, garbage included). **retained** = gc→gc `heapUsed` growth across the
  whole 1,000-iteration pass (not per tick); near zero means steady state.
- Process CPU % is lifetime average (CPU seconds / uptime).

v1.1 targets: ≥5× fewer µs/tick, near-zero steady-state alloc/tick, smaller
`.streamDeckPlugin` with zero behavior change, RSS soak slope < 1 MB/30 min,
zero orphan processes after the full suite.

## Entries

### 2026-12-24: 1.9 against the released 1.8.0, plugin process only

1.9 measures the same as 1.8.0 for keys, dials and strips, and costs less
with a long Gadget list. Nothing here measures the Stream Deck app, its
drawing, a device or the settings panels, and this is not a soak.

**Subjects.** The released 1.8.0 pack `d3249010…` (`bin/plugin.js`
`72ddfa37…`, 620,186 B) and a 1.9.0.0 pack `0e8b266b…` (`bin/plugin.js`
`e2a0cede…`, 651,855 B). `hwsm.node` is the same file in both
(`7aa0d75a…`). After that pack the settings panels, the docs, the short
names on faces and the rules for a reading shown in place of a missing one
changed. No key or dial here shows a reading in place of a missing one.

**Method.** `npm run perf:plugin`, as in the 2026-10-25 comparison: one
mock Stream Deck app with a simulated + XL, the same settings documents
and the same synthetic catalog of 600 readings for both, a fresh plugin
process per run, order A B B A, 30 s windows after 30 s of warm-up (75 s
and 315 s where a graph has a window to fill). Node v24.16.0, 1 s poll. My
PC was rendering for another project meanwhile, so I first ran 1.8.0
against itself four times: its own runs spread from 0.22 to 0.25% of one
core on `deck` and from 0.35 to 0.44% on the split strip.

Medians, 1.8.0 / 1.9.0:

| Workload | CPU % of one core | Private MB | Handles | Alloc MB/s | Image B/s | Feedback B/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `deck`: 36 keys, six dials | 0.235 / 0.238 | 33.9 / 34.2 | 196 / 196 | 0.77 / 0.78 | 25,008 / 25,005 | 7,831 / 7,830 |
| `dense`: 36 four-reading keys, six dials | 0.582 / 0.482 | 39.8 / 40.7 | 196 / 196 | 1.26 / 1.27 | 73,309 / 73,309 | 7,831 / 7,831 |
| `trend-5m`: 36 sparkline keys, six two-row dials | 0.492 / 0.464 | 51.7 / 49.1 | 196 / 196 | 1.29 / 1.24 | 82,417 / 82,377 | 35,393 / 35,387 |
| `strip-whole-xl`: one graph across six dials | 0.304 / 0.284 | 34.4 / 34.9 | 196 / 196 | 0.45 / 0.44 | 0 / 0 | 14,757 / 14,759 |
| Split strip, Ambient on 48 readings beside Group on 32 | 0.389 / 0.387 | 54.1 / 55.5 | 196 / 196 | 1.34 / 1.34 | 0 / 0 | 42,637 / 42,640 |

Both builds sent the same number of pictures in every window. Two runs of
one build differed by up to 0.14 points of CPU here, so none of the CPU
differences counts, the lower figures included. The split strip is one
workload more than the repository's harness has.

**Hiding, showing, losing HWiNFO.** A page of twelve keys and a split strip
left the deck and came back twelve times, and three of those times the
source went away as well (a one-off driver on the same mock app, two runs
per build, the plugin's own waits shortened). In both builds the page was
drawn again after 48 ms, and keys had values again 1.0 s after the source
came back. Meanwhile the handle count did not move, no settings were
written and nothing was sent to a hidden key.

**Gadget with many readings.** Since 1.9 the next Gadget read starts no
sooner than ten times what the last one took. The packaged plugins ran on
Node 20.20.2, as in the Stream Deck app, with six dials and a throwaway
registry key whose first row changed every 2 s. "Thread" is the share of
the plugin's one thread in use over 12 s. "Late" counts the dial turns, of
120, whose picture took more than 50 ms.

| Ticked readings, Read every | Thread, 1.8.0 / 1.9.0 | Late, 1.8.0 / 1.9.0 | Slowest turn, 1.8.0 / 1.9.0 |
| --- | ---: | ---: | ---: |
| 39, 1 s | 1.1% / 1.1% | 0 / 0 | 18 / 17 ms |
| 200, 1 s | 4.8% / 4.8% | 0 / 3 | 45 / 64 ms |
| 554, 1 s | 18.2% / 9.6% | 21 / 4 | 234 / 194 ms |
| 554, 250 ms | 69.9% / 10.3% | 42 / 12 | 186 / 180 ms |

Two runs per build, order A B B A, each on a fresh key, except the thread
share of the two short lists: those reads are not spaced out, and there
the table has the median of four runs in which both builds read one key at
the same time. On fresh keys 1.9 had come out higher at 200 readings (5.7
and 6.4% against 5.4 and 4.7%); on one shared key the difference is gone.

A read takes as long as before, so a turn that lands on one still waits
for it. The price of the spacing: at 554 readings the list is read about
every 2 s instead of every second. HWiNFO rewrites it every 2 s on my PC.

### 2026-11-12: an app restart, an HWiNFO restart and a sleep on the 1.8 plugin

The soak below held none of the three events the release runbook asks
for, so I ran them on the same plugin bytes the next day, sampled by
`scripts/soak-monitor.mjs`; `native/hwsm/TESTING.md` rows 11 to 13 have
the times. After the Stream Deck app restart, a new plugin process
opened HWiNFO's shared memory 19 s after the app started. After the
HWiNFO restart, the plugin logged one WARN while HWiNFO was down and
reopened 13 s after it came back. Through an S3 sleep of 2 minutes the
plugin process stayed the same, both decks reconnected and the + XL's
dials were restored, with nothing at WARN or ERROR until I restarted
HWiNFO about 6 minutes after the wake. That restart was needed because
HWiNFO's readings from my USB-attached PSU had stopped changing after
the sleep; it and one more by my HWiNFO launcher, after it reset the
PSU's USB link, went the same way for the plugin (one WARN each,
reopened 6 and 8 s after HWiNFO came back). No ERROR line in any of it.

### 2026-11-11: a 48 hour soak of the 1.8 plugin on the deck

**Soak.** The 1.8 candidate's plugin (`bin/plugin.js` `72ddfa37…`, with
its `manifest.json` and `en.json`) with live HWiNFO, my Stream Deck + XL
and a 15-key Stream Deck connected (and three Virtual Stream Decks),
sampled every 60 s by `scripts/soak-monitor.mjs`, 2026-11-09 23:03 to
2026-11-11 23:04 local:

| Soak | Value |
| --- | ---: |
| Window | 48.0 h, 2,884 samples, none more than 61 s apart |
| Plugin restarts / Stream Deck app restarts | 0 / 0 |
| New log WARN / ERROR lines | 0 / 0 |
| Samples without HWiNFO running | 0 |
| RSS slope | -0.19 MB/30 min |
| Private bytes slope | +0.02 MB/30 min |
| Private bytes, hourly means (hours from the first sample) | 64.7 to 68.0 MB |
| Handles / threads | 184 to 185 / 12 |
| Avg CPU | 0.22% |

One plugin process ran the whole window, and so did one Stream Deck app
and one HWiNFO (running since 2026-11-06). The plugin's private bytes held
64.7 to 67.4 MB in hourly means on the first day and 66.7 to 68.0 MB on
the second, against 64 to 67 MB in the quiet 7.2 hour run of the
2026-10-27 entry. Both physical decks reconnected twice, at 23:38 on
2026-11-10 and 08:16 on 2026-11-11; each time the plugin logged "Restored
6 dials after their deck reconnected" and went on. Five times HWiNFO's
mutex stayed busy through the plugin's retries, and each time the plugin
skipped at least one read (logged once per busy run, at INFO).

The plugin's files did not change during the window. The settings panels
did: I put three panel builds on the deck in it without restarting the
plugin (a panel's files load when it opens), so the candidate's own
panels ran only its last 7.5 hours. The app's saved profiles hold 1,584
Sensor Reading keys, 172 Sensor Dials, 167 detail slots and 7 HWiNFO
Control keys; which pages the decks showed, and when, is not recorded.
The PC did not sleep. In ten single minutes the monitor saw a second
process running a `bin/plugin.js`; each fell within two minutes of one of
my panel capture runs, whose harness (`scripts/pi-harness.mjs`) starts its
own copy, and the monitor kept to the one plugin process.

### 2026-11-08: the settings panels drop the vendored component library

The 2026-07-04 footprint entry ruled `ui/sdpi-components.js` (55,823 B)
a keep. Then each sensor panel drew 28 sdpi elements (v1.1.0). Since
1.7.0 (11b9645b) the panels are native controls and draw none: they call
only the library's socket client and its two settings stores. I ported
those to `ui/pi-client.js` (6,867 B) from sdpi-components v4.0.1, and
the vendored file leaves the pack with the Lit 2.4 it bundles. This
supersedes that ruling and the "sdpi-components keep" in the DONE entry;
both stay below as history.

| Measure | ui/sdpi-components.js | ui/pi-client.js |
| --- | ---: | ---: |
| Bytes (gzip -9) | 55,823 (16,925) | 6,867 (2,500) |
| V8 compile, node 24.16.0 `vm.Script`, median of 380 | 0.79 ms | 0.09 ms |

Each compile pass ran on a fresh source string, so V8's cache never
served one. The library's run at load (Lit and its element definitions)
is not in these numbers.

| Panel scripts, the client swap alone | Before | After |
| --- | ---: | ---: |
| Sensor Dial | 889,390 B | 840,230 B |
| Sensor Reading (key) | 618,052 B | 568,892 B |
| HWiNFO Control | 212,595 B | 163,435 B (23% less) |

The detail tile page never loaded the library. The port keeps the
library's order and names: `SDPIComponents`, the settings channel first,
at most one shared-settings read per panel (the Control panel makes
none), and every save through the client's
own setSettings or setGlobalSettings, so the shell still counts it. A
one-off harness drove both clients through the same fake socket and
found every frame, dispatch and save the same. Every e2e:pi suite passes
on the port.

### 2026-10-27: the 1.8 soak on the deck, and what a strip graph screen cost in memory

**Soak.** The 1.8 candidate (`bin/plugin.js` `0a5d794a…`) on my + XL
with live HWiNFO, sampled every 60 s by `scripts/soak-monitor.mjs`,
2026-10-26 21:17 to 2026-10-27 10:18 local:

| Soak | Value |
| --- | ---: |
| Window | 13.0 h, 782 samples |
| New log WARN / ERROR lines | 0 / 0 |
| Handles | 175 to 175 (max 175) |
| Longest same-PID run | 7.2 h, 431 samples |
| RSS slope, that run | -0.21 MB/30 min |
| Private bytes slope, that run | +0.20 MB/30 min |
| Avg CPU, that run | 0.12% |
| Stream Deck app restarts / plugin restarts | 5 / 5 |

The app restarted 5 times in the window, 4 of them overnight with no one
at the desk. Windows logged no crash for it, and nothing in my scripts
stops the app. The plugin started again with the app each time. The
quiet 7.2 hour run held 64 to 67 MB private bytes in hourly means.

One run did not stay flat. From 21:58 it held 65 to 71 MB private bytes
until 00:10, then rose to 78, 85 and 100 MB and held 102 to 105 MB until
the app restart at 00:51 ended it. Handles (175) and threads (12) stayed
flat. The rise falls in a window of work in the strip panel on the deck;
I did not record which screen the strip showed.

**Cause: a strip graph screen, through V8's young generation.** Under a
mock Stream Deck app (headless, the plugin's own process), a
strip showing a Group, Fleet or Ambient graph (Every temperature,
Cooling, Core clocks; the Fleet look left the strip before 1.8) held 95
to 104 MB private bytes against about 60 MB for a Trend strip. The heap after a full collection stayed at 11
to 12 MB in every run, so nothing was retained: as in the entry below,
V8 grew the new space to 32 MB while allocation stayed over about
1 MB/s. Two causes in the strip code:

- A strip that held the widest slice width built its scene three times
  a frame, starting its ladder from the finest width each time. Fixed in
  `bf65d7a`: between probes (every 15 frames, and whenever the strip's
  settings or screen change) the ladder starts at the width it holds.
  `test/strip-slice-ladder.test.ts`.
- One rule-screen frame allocated 1.9 to 5.9 MB: arrays and copies per
  bucket, per cell and per path step. Fixed in lane34 (`1fd9888` to
  `af4916f`): bins, heat cells, trails and points sit in typed arrays a
  build reuses, path data goes through one reused byte buffer, and the
  scratch gives back every 30 builds what those builds did not use. The
  slices are the same bytes: 12,009 frames and 62,317 slices against the
  old code, and two more corpora of about 10,400 frames each from
  different seeds, 0 differing on Node 24 and Node 20.
  `test/strip-frame-scratch.test.ts` pins a digest of 514 frames,
  `test/strip-frame-garbage.test.ts` fails if any view a person can
  pick allocates more than 0.2 MB a frame over what it does now, and
  `test/strip-scratch-giveback.test.ts` checks the scratch gives back
  what the rule screens grew.

Bytes allocated per frame, median of 3 after 50 warm-up frames, Node 20,
at the readings a pane draws (`cff212c` / after):

| Strip | MB a frame |
| --- | ---: |
| Group rows, 32 readings | 1.89 / 0.35 |
| Group Now, 32 | 3.49 / 0.46 |
| Group Spread, 32 | 5.87 / 0.57 |
| Group lines, 8, Theme | 2.15 / 0.94 |
| Ambient, 48 | 2.25 / 0.41 |
| Trend, 1 reading | 0.78 / 0.44 |

The plugin with the Every temperature strip on view, 12 minutes each,
before then after, minutes 5 to 12:

| | `cff212c` | after |
| --- | ---: | ---: |
| Private MB, last 5 min | 98.7 | 71.3 |
| New space, max | 32 MB | 8 MB |
| Allocation | 1.80 MB/s | 1.00 MB/s |
| CPU | 0.178 s/min | 0.288 s/min |
| Scavenges / major collections, whole run | 271 / 6 | 693 / 18 |

The trade is CPU: about 0.11 s a minute more on this screen (0.30% to
0.48% of one core) for about 27 MB less. The smaller young generation is
collected more often. V8's own collection phases account for about a
quarter of the rise (0.004 to 0.030 s/min); I did not pin down the rest.
In a separate set of four runs at once, 16 minutes each, the same code
made to allocate 0.58 MB a frame more put the new space back at 32 MB
and private bytes at 94 to 101 MB, and used 0.08 s/min against 0.27 for
the plain code, so the cost follows the young generation, not the
drawing. Frame CPU went down in every case measured (median of 300
frames; Ambient at 48, for example, 0.47 to 0.32 ms on Node 20).

**Open.**

- The soak above ran the bytes before these fixes. A soak of the final
  1.8 bytes on the deck is owed. Update: the 2026-11-11 entry soaks the
  1.8 candidate's plugin for 48 hours; which strip screens showed is not
  recorded.
- Every temperature allocates 0.87 to 0.91 MB/s after the fix, close to
  the rate at which V8 stops shrinking the new space. Data with a gap
  every 3 columns still allocates 3.4 to 4.9 MB a frame.

### 2026-10-25: memory follow-up, Trend windows and the live sweep

Two figures from the entry below: a full 15 minute Trend window deck held
about 44 MB more private bytes than the same deck without windows and
allocated 9.3 MB/s, although the history store is capped at 2 MiB; and
on live HWiNFO the 555-key sweep held 105.2 MB in 1.8 against 68.6 MB in
1.7.1 while the synthetic sweep showed no gap.

**Cause, both cases: V8's young generation, not retained data.**

- Heap snapshots (`v8.writeHeapSnapshot` from a preload in the plugin
  under the harness) put the live heap at 15.5 MB on the 5 minute Trend
  deck at 6 minutes, and 14.5 MB (1.7.1) against 16.5 MB (1.8) on the live
  sweep. The 2 MB difference is mostly code and strings.
- The difference is committed young-generation space.
  `v8.getHeapSpaceStatistics()` sampled every 5 s showed the new space
  stepping 8, 16, then 32 MB during the 5 minute Trend warm-up, and
  reaching 64 MB on the live sweep in 1.8 within 90 s while 1.7.1 sat at
  32 MB. In these runs V8 grew the space as allocation stayed high and only
  shrank it while allocation stayed near or under 1 MB/s, so private bytes
  follow allocation and run length.
- The synthetic sweep allocates 8.6 to 10.2 MB/s in every build, so all
  of them reach the same 64 MB within the window. That is why it showed
  no gap.
- A live sweep held for 10 minutes before measuring puts every build at
  the same level (table below): 169.4 MB for 1.7.1, 176.5 MB for 1.8
  before the fix, 171.7 MB after. The 1.7.1 / 1.8 gap at 90 s was 1.8
  getting there sooner.

**Where the allocation came from.** A sampling heap profile counting
collected objects too (inspector `HeapProfiler.startSampling`, 1 KB
interval, 30 s, after warm-up) attributes:

- 5 minute Trend deck, 9.4 MB/s in total: 7.5 MB/s to the Trend drawing
  (`timelineSvg` 4.1, its path writer 3.4). Measured alone, one key face
  cost 192 KB (5 minutes) and 230 KB (15 minutes): a tuple per point, a
  rest copy and a string per path step. View building was 0.36 MB/s.
- Live sweep, 6.5 MB/s against 4.8 MB/s for 1.7.1:
  - the key alert tick, 0.72 MB/s: a copy of every tracked key plus fresh
    arrays and views per key every tick, for keys with no limits;
  - the Tahoma lens label fit, 0.98 MB/s against 0.73 for 1.7.1's;
  - the contrast search for lifted colors.

**Fixes** (lane4/memory):

- `89b5296` The Trend drawing keeps points in reused float64 arrays and
  writes path data into one reused byte buffer. About 4 KB per key face.
  The bytes drawn are the same: 86,400 randomized drawings compared
  byte for byte against the old code, and a digest test in
  `test/history-payload.test.ts`.
- `683f4b8` A view copies its columns out at their count into one
  buffer, and the store hands back the frozen view it last built from a
  ring while the series revision, width, instant and linked keys are the
  same (a dial repaints every tick while the data holds still).
  `f3e24b0` took that reuse out on a suspicion that kept views were being
  promoted; the rerun below disproved it and `bfea79b` reverted it, so
  the code measured as "after" is the code on the branch.
- `5a0309e` A key without limits and without alert state steps without
  building anything; the tick walks the map in place.
- `6e4502e` The fitted lens label (per face font) and lifted colors are
  remembered in bounded memos.

**Method.** `npm run perf:plugin`, harness hash `17419ba0…` (this tree's
harness, so these runs do not merge with the entry below). Subjects:
1.7.1 is the release pack `f6f5c28d…` (`bin/plugin.js` `8fa6fdfc…`);
"before" is the integration tree at `952a926`, `bin/plugin.js`
`f09b076f…`; "after" is `6e4502e`, `cfce3899…`. Three subjects in the
order A B C C B A, a fresh plugin process per run, warm-up as in the
entry below; trend-15m ran as three invocations (A B, C A, B C) pooled.
Same bench, 2026-10-25 04:31 to 08:15 local, other lanes building and
testing meanwhile. Medians, 1.7.1 / before / after:

| Workload | Runs | CPU % | Private MB | Alloc MB/s | GC ms/s | Image B/s | Feedback B/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| trend-none | 2+2+2 | 0.286 / 0.329 / 0.319 | 40.2 / 42.9 / 44.8 | 1.54 / 1.73 / 1.50 | 0.11 / 0.15 / 0.17 | 56,516 / 56,521 / 56,512 | 29,454 / 29,456 / 29,452 |
| trend-1m | 2+2+2 | 0.274 / 0.370 / 0.454 | 40.8 / 51.7 / 51.3 | 1.52 / 3.85 / 1.08 | 0.11 / 0.11 / 0.79 | 56,509 / 39,614 / 39,613 | 29,450 / 23,014 / 23,001 |
| trend-5m | 2+2+2 | 0.250 / 0.552 / 0.341 | 48.5 / 75.7 / 55.2 | 1.44 / 9.27 / 1.25 | 0.03 / 0.16 / 0.07 | 55,889 / 82,491 / 82,494 | 29,127 / 35,397 / 35,380 |
| trend-15m | 2+2+2 | 0.233 / 0.449 / 0.347 | 67.0 / 110.5 / 64.3 | 1.42 / 9.37 / 1.25 | 0.03 / 0.08 / 0.03 | 55,877 / 85,344 / 85,360 | 29,121 / 36,910 / 36,909 |
| sweep | 2+2+2 | 0.940 / 1.001 / 1.024 | 100.0 / 102.4 / 100.9 | 8.64 / 10.17 / 8.96 | 0.12 / 0.11 / 0.15 | 636,418 / 636,411 / 636,383 | 7,822 / 7,821 / 7,821 |
| deck | 2+2+2 | 0.236 / 0.315 / 0.270 | 32.1 / 41.1 / 35.0 | 0.70 / 0.94 / 0.86 | 0.13 / 0.44 / 0.22 | 18,722 / 18,722 / 18,721 | 7,821 / 7,821 / 7,821 |
| live sweep | 2+2+2 | 0.663 / 0.870 / 0.671 | 68.7 / 108.0 / 70.8 | 5.01 / 6.84 / 4.71 | 0.11 / 0.21 / 0.09 | 275,688 / 272,601 / 264,608 | 2,326 / 2,346 / 2,119 |
| live deck | 2+2+2 | 0.208 / 0.287 / 0.250 | 33.9 / 40.4 / 37.8 | 0.48 / 0.88 / 0.80 | 0.16 / 0.40 / 0.25 | 17,938 / 17,641 / 17,595 | 2,159 / 2,280 / 2,089 |
| live sweep, 600 s warm-up | 1+1+1 | 0.480 / 0.569 / 0.415 | 169.4 / 176.5 / 171.7 | 4.57 / 6.10 / 4.39 | 0.02 / 0.06 / 0.02 | 244,542 / 241,511 / 232,365 | 2,688 / 2,505 / 2,478 |

A rerun of trend-none and trend-1m (08:35 to 08:57, same order, "after"
replaced by `f3e24b0` without the view reuse, `bin/plugin.js`
`499f0868…`) gave trend-1m 0.279 / 0.356 / 0.395% CPU, 41.0 / 50.8 /
50.0 MB private, 1.52 / 3.85 / 1.03 MB/s and 0.13 / 0.10 / 0.70 ms/s GC
(45 and 52 collections per run against 21 and 22), and trend-none
40.5 / 42.1 / 44.9 MB.

What the numbers say:

- **Trend windows.** At 5 and 15 minutes, allocation drops from 9.3 to
  1.25 MB/s, under 1.7.1's 1.42 to 1.44 on the same documents, and CPU
  from 0.449 to 0.347% (15 minutes) and 0.552 to 0.341% (5 minutes).
  Private bytes at 15 minutes go from 110.5 to 64.3 MB (1.7.1: 67.0; the
  two "after" runs held 58.1 and 70.5). At 5 minutes 75.7 to 55.2 MB
  (1.7.1: 48.5). The faces are the same bytes:
  image and feedback bytes per second match "before" within 0.02%.
- **Live sweep.** 108.0 to 70.8 MB private at 90 s (1.7.1: 68.7),
  allocation 6.84 to 4.71 MB/s (1.7.1: 5.01), CPU 0.870 to 0.671%. Held
  10 minutes, all three builds sit at 169 to 177 MB. That level is V8
  sizing for a 555-key deck, and 1.7.1 reaches it too.
- **Deck.** The 42-context deck drops from 41.1 to 35.0 MB (1.7.1: 32.1)
  and its GC pause from 0.44 to 0.22 ms/s.
- **trend-1m** is the exception. Allocation drops from 3.85 to about
  1.05 MB/s, private bytes stay at 50 to 51 MB, and CPU rises by 0.04 to
  0.08 points of one core (0.356 to 0.395%, and 0.370 to 0.454% in the
  first set). Every extra collection is a scavenge: `PerformanceObserver`
  GC entries from a preload showed only minor collections and the new
  space at 1 to 4 MB (8 to 16 MB before the fix), so V8 scavenges about
  once a second. The kept view is not the cause (rerun above).
- **trend-none** moved from 42.9 and 42.1 MB to 44.8 and 44.9 MB
  private (the two sets) with less allocation and fewer collections. I did not
  find a retained cost behind it; the label and color memos and the
  alert path hold a few hundred small entries at most.

**Open.**

- Where private bytes settle over hours is still the soak's question,
  for every build: on a 555-key deck the plugin reached about 170 MB in
  11 minutes in 1.7.1 as well. The plugin cannot set V8's young-generation
  limit, because the Stream Deck app starts Node.
- trend-1m's extra scavenges (about 0.6 ms/s) and the 2 MB on
  trend-none are not explained beyond the V8 sizing above.
- All of this ran on the harness's Node 24. The app runs plugins on
  Node 20, whose V8 may size its young generation differently.

### 2026-10-25: the 1.8 candidate against 1.7.1.0, plugin process only

A matched comparison of what the plugin process costs and sends: both
builds under the same mock Stream Deck app, the same settings documents
and the same producer. Nothing here measures the Stream Deck app, QtSvg
or a device; those are listed as owed at the end. Remote PCs and the
launch addon (`hwlaunch.node`) were later parked to 1.8.1; their rows
stay here as a record of these runs and are not in 1.8.

**Subjects.** 1.7.1 is the release asset itself, pack `f6f5c28d…`
(388,579 B), extracted by the harness: `bin/plugin.js` `8fa6fdfc…`
(246,422 B), `hwsm.node` `7aa0d75a…`. 1.8 is the integration branch at
`0974a2b` built in a lane worktree (`npm run build`): `bin/plugin.js`
`d1844eb8…` (460,094 B; 144,485 B gzip against 76,102 B for 1.7.1), a
local `hwsm.node` `95ae41e5…` and `hwlaunch.node`. Not a pack.

**Harness.** `npm run perf:plugin` (`scripts/perf-plugin.mjs`, harness
hash `c8d53e87…` as recorded in each result file):

```
node scripts/perf-plugin.mjs --subject 1.7.1=<1.7.1 pack> \
  --subject 1.8=com.lawrensen.hwinfo.sdPlugin --workload <names> \
  [--source live] [--repeat 1] --out <file.json>
node scripts/perf-plugin.mjs --merge <file.json ...>
```

Method:

- ABBA order, two runs per build per workload, each run a fresh plugin
  process. trend-15m ran as two invocations (A B, then B A) pooled with
  `--merge`.
- Warm-up 45 s, or the workload's history window plus 15 s so its graphs
  are full when measured (75 s for the strips and trend-1m, 315 s for
  trend-5m, 915 s for trend-15m), then a 45 s window. Default 1 s poll.
- Session 2026-10-24 21:14 to 2026-10-25 01:37 local on this bench
  (Ryzen 9 9950X3D2, 32 threads, Windows 10 19044). Other lanes were
  building and testing on the machine meanwhile; the e2e lock kept other
  plugin harnesses off it.
- The plugin ran under the harness's Node v24.16.0. The Stream Deck app
  runs plugins on its bundled Node 20, so the absolute figures belong to
  this runtime.
- `catalog` is `scripts/fake-hwinfo-catalog.mjs`: a real named mapping of
  600 synthetic readings (25 sensors x 24), republished every second,
  every fifth reading holding still. `live` reads this PC's running
  HWiNFO (Shared Memory, read-only, 555 readings, written every 2 s),
  with the inventory taken once from `src/probe.ts --json` so both builds
  bind the same keys.
- CPU is the plugin process's cycle counter (`QueryProcessCycleTime`),
  converted at a calibrated 4.295 GHz. At 0.1 to 1% of a core, the
  15.6 ms ticks behind process times give a few ticks a minute, so that
  figure stays in the JSON as a cross-check only.
- RSS, heap and GC come from an in-process sampler
  (`node --import scripts/lib/perf-probe-preload.mjs`, once a second).
  Allocation is the sum of every rise in used heap between collections,
  from `v8.GCProfiler`. Private bytes and handles come from an external
  PowerShell sampler every 2 s.
- Traffic is every message the plugin sends to the mock app, counted as
  whole messages on the socket (JSON and data URI included), per context
  and in aggregate.

The table gives medians (1.7.1 / 1.8) over each build's runs. The result
files hold every run and the full per-metric tables: busiest second,
event-loop share, RSS, heap, per-context rates, and p50/p95 bytes per
call.

**Workloads** (`node scripts/perf-plugin.mjs --list`). Both builds get the
same documents, and 1.7.1 draws what it draws for fields it does not
know:

- strip-*: six (or four) independent dials.
- trend-*: its plain sparkline and two-row dial.
- calc32: Sensor missing on 32 keys.
- remote: Sensor missing on 4 keys.

So on those rows the 1.7.1 column is the old build on the same deck, not
the same function. The `-base` rows and `trend-none` are 1.8 on the same
deck without the feature. Every row runs on the simulated + XL (type 13)
except `dials-plus` and `strip-*-plus` on the simulated + (type 7), and
`sweep`, a key for every catalog reading on a simulated 5 x 3 deck plus
six dials. Strips use a 1 minute window: a strip repaints only the
slices whose pixels change, so a window that is not yet full understates
its cost.

Synthetic catalog, 600 readings:

| Workload | Runs | CPU % (1.7.1 / 1.8) | Private MB (1.7.1 / 1.8) | Handles (1.7.1 / 1.8) | Alloc MB/s (1.7.1 / 1.8) | Image B/s (1.7.1 / 1.8) | Feedback/s (1.7.1 / 1.8) | Feedback B/s (1.7.1 / 1.8) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| deck | 2+2 | 0.246 / 0.371 | 32.1 / 39.4 | 205 / 205 | 0.69 / 0.90 | 18,723 / 18,724 | 6.0 / 6.0 | 7,821 / 7,822 |
| dense | 2+2 | 0.353 / 0.530 | 38.5 / 44.0 | 205 / 205 | 1.07 / 1.33 | 73,307 / 73,316 | 6.0 / 6.0 | 7,821 / 7,821 |
| sweep | 2+2 | 0.987 / 1.040 | 99.6 / 101.6 | 205 / 205 | 8.63 / 9.68 | 636,390 / 636,432 | 6.0 / 6.0 | 7,821 / 7,822 |
| dials-theme | 2+2 | 0.143 / 0.179 | 30.9 / 32.0 | 205 / 205 | 0.20 / 0.35 | 0 / 0 | 6.0 / 6.0 | 7,822 / 7,822 |
| dials-glass | 2+2 | 0.171 / 0.207 | 31.2 / 32.3 | 205 / 205 | 0.39 / 0.54 | 0 / 0 | 6.0 / 6.0 | 12,026 / 12,025 |
| dials-tint | 2+2 | 0.157 / 0.193 | 30.5 / 32.4 | 205 / 205 | 0.27 / 0.43 | 0 / 0 | 6.0 / 6.0 | 17,306 / 17,304 |
| dials-outline | 2+2 | 0.152 / 0.185 | 30.7 / 32.4 | 205 / 205 | 0.25 / 0.38 | 0 / 0 | 6.0 / 6.0 | 14,659 / 14,661 |
| dials-clear | 2+2 | 0.146 / 0.181 | 30.6 / 32.1 | 205 / 205 | 0.20 / 0.34 | 0 / 0 | 6.0 / 6.0 | 7,347 / 7,349 |
| dials-plus | 2+2 | 0.136 / 0.142 | 30.4 / 31.7 | 205 / 205 | 0.13 / 0.24 | 0 / 0 | 4.0 / 4.0 | 5,246 / 5,246 |
| strip-whole-xl | 2+2 | 0.171 / 0.260 | 30.4 / 32.8 | 205 / 205 | 0.19 / 0.51 | 0 / 0 | 6.0 / 6.0 | 7,826 / 9,510 |
| strip-split-xl | 2+2 | 0.165 / 0.276 | 30.4 / 33.0 | 205 / 205 | 0.19 / 0.51 | 0 / 0 | 6.0 / 6.0 | 7,827 / 9,157 |
| strip-whole-plus | 2+2 | 0.150 / 0.220 | 30.0 / 32.9 | 205 / 205 | 0.13 / 0.41 | 0 / 0 | 4.0 / 4.0 | 5,249 / 7,510 |
| strip-split-plus | 2+2 | 0.147 / 0.238 | 30.0 / 32.6 | 205 / 205 | 0.13 / 0.42 | 0 / 0 | 4.0 / 4.0 | 5,248 / 7,418 |
| strip-whole-xl-tint | 2+2 | 0.183 / 0.267 | 31.3 / 32.7 | 205 / 205 | 0.26 / 0.55 | 0 / 0 | 6.0 / 6.0 | 17,313 / 18,279 |
| strip-whole-xl-outline | 2+2 | 0.180 / 0.268 | 31.3 / 32.7 | 205 / 205 | 0.23 / 0.53 | 0 / 0 | 6.0 / 6.0 | 14,666 / 15,462 |
| strip-whole-xl-glass | 2+2 | 0.197 / 0.282 | 31.4 / 33.2 | 205 / 205 | 0.37 / 0.59 | 0 / 0 | 6.0 / 6.0 | 12,033 / 13,722 |
| strip-whole-xl-clear | 2+2 | 0.168 / 0.272 | 30.6 / 33.1 | 205 / 205 | 0.18 / 0.54 | 0 / 0 | 6.0 / 6.0 | 7,352 / 13,840 |
| calc32 | 2+2 | 0.221 / 0.452 | 31.6 / 43.3 | 205 / 205 | 0.40 / 1.22 | 2,587 / 28,251 | 6.0 / 6.0 | 7,821 / 7,821 |
| calc32-base | 2+2 | 0.260 / 0.313 | 32.1 / 33.8 | 205 / 205 | 0.55 / 0.74 | 23,719 / 23,719 | 6.0 / 6.0 | 7,821 / 7,821 |
| remote | 2+2 | 0.246 / 0.321 | 31.8 / 34.9 | 205 / 207 | 0.51 / 0.72 | 20,062 / 20,720 | 6.0 / 5.9 | 7,821 / 7,735 |
| remote-base | 2+2 | 0.244 / 0.294 | 32.5 / 33.8 | 205 / 205 | 0.52 / 0.71 | 20,061 / 20,060 | 6.0 / 6.0 | 7,821 / 7,821 |
| trend-none | 2+2 | 0.339 / 0.395 | 40.7 / 41.8 | 205 / 205 | 1.54 / 1.66 | 56,506 / 56,506 | 6.0 / 6.0 | 29,449 / 29,448 |
| trend-1m | 2+2 | 0.311 / 0.411 | 40.2 / 50.8 | 205 / 205 | 1.52 / 3.79 | 56,516 / 39,610 | 6.0 / 6.0 | 29,454 / 23,001 |
| trend-5m | 2+2 | 0.317 / 0.605 | 47.4 / 75.4 | 205 / 205 | 1.44 / 9.27 | 56,511 / 82,501 | 6.0 / 6.0 | 29,451 / 35,395 |
| trend-15m | 2+2 | 0.237 / 0.522 | 65.6 / 109.5 | 205 / 205 | 1.42 / 9.34 | 56,511 / 86,298 | 6.0 / 6.0 | 29,451 / 37,317 |

Live HWiNFO on this bench, 555 readings:

| Workload | Runs | CPU % (1.7.1 / 1.8) | Private MB (1.7.1 / 1.8) | Handles (1.7.1 / 1.8) | Alloc MB/s (1.7.1 / 1.8) | Image B/s (1.7.1 / 1.8) | Feedback/s (1.7.1 / 1.8) | Feedback B/s (1.7.1 / 1.8) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| deck | 2+2 | 0.231 / 0.314 | 33.8 / 40.5 | 205 / 205 | 0.49 / 0.86 | 18,222 / 18,294 | 1.9 / 1.9 | 2,471 / 2,526 |
| sweep | 2+2 | 0.799 / 0.969 | 68.6 / 105.2 | 205 / 205 | 4.06 / 6.14 | 229,566 / 271,112 | 1.8 / 1.8 | 2,383 / 2,353 |

CPU of every run (% of one core from cycles), the busiest one-second step,
and GC pause:

| Workload | Warm-up s | 1.7.1 CPU % per run | 1.8 CPU % per run | 1.7.1 busiest s % | 1.8 busiest s % | 1.7.1 GC ms/s | 1.8 GC ms/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| deck | 45 | 0.240, 0.251 | 0.355, 0.387 | 0.54, 0.63 | 0.68, 1.74 | 0.14, 0.14 | 0.45, 0.47 |
| dense | 45 | 0.393, 0.313 | 0.604, 0.456 | 1.08, 0.69 | 1.20, 0.96 | 0.60, 0.51 | 1.44, 0.76 |
| sweep | 45 | 0.986, 0.989 | 1.035, 1.044 | 2.13, 2.64 | 1.98, 2.41 | 0.13, 0.13 | 0.11, 0.15 |
| dials-theme | 45 | 0.140, 0.146 | 0.173, 0.184 | 0.50, 0.62 | 0.58, 0.68 | 0.04, 0.04 | 0.06, 0.06 |
| dials-glass | 45 | 0.170, 0.171 | 0.207, 0.206 | 0.60, 0.63 | 1.07, 0.84 | 0.07, 0.07 | 0.10, 0.09 |
| dials-tint | 45 | 0.156, 0.157 | 0.189, 0.197 | 0.57, 0.55 | 0.67, 0.70 | 0.05, 0.05 | 0.08, 0.08 |
| dials-outline | 45 | 0.151, 0.154 | 0.188, 0.182 | 0.48, 0.55 | 0.59, 0.55 | 0.04, 0.04 | 0.07, 0.07 |
| dials-clear | 45 | 0.143, 0.149 | 0.184, 0.178 | 0.49, 0.46 | 0.55, 0.56 | 0.03, 0.03 | 0.06, 0.06 |
| dials-plus | 45 | 0.121, 0.150 | 0.142, 0.142 | 0.17, 0.24 | 0.26, 0.33 | 0.03, 0.03 | 0.04, 0.05 |
| strip-whole-xl | 75 | 0.170, 0.173 | 0.256, 0.265 | 0.71, 0.62 | 0.54, 0.56 | 0.05, 0.06 | 0.12, 0.13 |
| strip-split-xl | 75 | 0.161, 0.168 | 0.273, 0.280 | 0.65, 0.78 | 1.58, 0.57 | 0.04, 0.04 | 0.12, 0.13 |
| strip-whole-plus | 75 | 0.151, 0.149 | 0.220, 0.220 | 0.35, 0.36 | 0.41, 0.44 | 0.03, 0.03 | 0.09, 0.09 |
| strip-split-plus | 75 | 0.144, 0.149 | 0.235, 0.241 | 0.30, 0.33 | 0.44, 0.50 | 0.03, 0.04 | 0.09, 0.09 |
| strip-whole-xl-tint | 75 | 0.179, 0.186 | 0.270, 0.264 | 0.66, 0.60 | 0.61, 0.72 | 0.06, 0.05 | 0.13, 0.14 |
| strip-whole-xl-outline | 75 | 0.179, 0.181 | 0.265, 0.270 | 0.82, 0.76 | 0.68, 0.79 | 0.05, 0.06 | 0.13, 0.13 |
| strip-whole-xl-glass | 75 | 0.194, 0.199 | 0.280, 0.283 | 0.86, 0.70 | 0.73, 0.76 | 0.09, 0.08 | 0.14, 0.14 |
| strip-whole-xl-clear | 75 | 0.166, 0.170 | 0.270, 0.274 | 0.73, 0.52 | 0.56, 0.57 | 0.04, 0.04 | 0.12, 0.13 |
| calc32 | 45 | 0.227, 0.214 | 0.451, 0.453 | 0.56, 0.54 | 1.43, 1.45 | 0.08, 0.08 | 0.63, 0.66 |
| calc32-base | 45 | 0.259, 0.262 | 0.311, 0.314 | 0.59, 0.66 | 0.72, 0.73 | 0.12, 0.12 | 0.19, 0.20 |
| remote | 45 | 0.245, 0.246 | 0.322, 0.320 | 0.65, 0.65 | 0.65, 0.63 | 0.11, 0.11 | 0.18, 0.19 |
| remote-base | 45 | 0.243, 0.245 | 0.290, 0.298 | 0.60, 0.60 | 0.84, 0.76 | 0.11, 0.10 | 0.16, 0.16 |
| trend-none | 45 | 0.344, 0.334 | 0.405, 0.385 | 0.86, 0.82 | 2.68, 0.85 | 0.14, 0.13 | 0.17, 0.17 |
| trend-1m | 75 | 0.298, 0.324 | 0.416, 0.406 | 0.62, 0.50 | 1.34, 1.38 | 0.12, 0.11 | 0.13, 0.12 |
| trend-5m | 315 | 0.338, 0.296 | 0.615, 0.594 | 0.70, 0.59 | 1.92, 1.66 | 0.04, 0.05 | 0.20, 0.16 |
| trend-15m | 915 | 0.253, 0.220 | 0.506, 0.537 | 0.63, 0.60 | 1.46, 2.81 | 0.03, 0.03 | 0.08, 0.11 |
| live deck | 45 | 0.230, 0.231 | 0.312, 0.315 | 0.70, 0.48 | 0.85, 0.77 | 0.16, 0.13 | 0.44, 0.40 |
| live sweep | 45 | 0.830, 0.768 | 0.957, 0.980 | 2.80, 2.95 | 2.92, 3.15 | 0.16, 0.09 | 0.18, 0.15 |

What the numbers say:

- **Old documents, old output.** On every workload whose documents carry
  no 1.8 field, 1.8 sends the same setImage and setFeedback calls per
  second and the same bytes per call (p50 and p95) as 1.7.1. Those
  workloads are deck, dense, sweep, the five dial looks, dials-plus,
  calc32-base, remote-base and trend-none. Aggregate bytes per second
  agree within 0.01% on the synthetic catalog; the live rows move by a
  few percent because live values differ between runs.
- **Fixed cost.** On those same workloads 1.8 takes between +0.006
  points of one core (dials-plus) and +0.18 (dense) more CPU: six dials
  0.14 to 0.18%, the 42-context deck 0.25 to 0.37%, the live deck 0.23 to
  0.31%. It also holds 1.1 to 7.3 MB more private bytes (the live sweep below
  is the exception) and allocates 0.1 to 1.1 MB/s more on the V8 heap. GC pause on the deck goes from 0.14 to
  0.46 ms/s. Handles are 205 in both (207 with two remote PCs).
- **Strips.** A whole strip or an equal split costs 0.22 to 0.28% of one
  core, against 0.15 to 0.20% for 1.7.1's independent dials on the same
  documents. It sends one setFeedback per dial per poll, the same as
  independent dials, at up to 1.9 times the bytes (Clear: 7,352 to
  13,840 B/s for six slices).
- **Looks.** In 1.8 the plugin's own CPU stays inside 0.18 to 0.21% for
  dials and 0.26 to 0.28% for a whole strip across the five looks. Tint
  and Outline send the largest faces (17.3 and 14.7 KB/s for six dials,
  the same as 1.7.1). What a look costs the app to draw is not measured
  here.
- **Trend windows are the largest new cost.** With the 15 minute window
  full:
  - Private bytes 65.6 to 109.5 MB, heap allocation 1.4 to 9.3 MB/s, CPU
    0.24 to 0.52%.
  - Key frames go from 2,355 to 3,637 bytes per message and dial frames
    from 4,910 to 6,265.

  At 5 minutes: private bytes 47.4 to 75.4 MB, allocation 1.4 to
  9.3 MB/s, CPU 0.32 to 0.61%. At 1 minute: private bytes 40.2 to
  50.8 MB, allocation 1.5 to 3.8 MB/s. 1.7.1's private bytes also rise
  with run length (40.2, 47.4 and 65.6 MB after about 2, 6 and 16 minutes of running), so
  compare within a row, not down the column. The 15 minute figure is
  after 16 minutes of running; where 1.8 levels off over hours needs the
  soak. Update: the allocation came from the Trend drawing and is fixed;
  see "memory follow-up" above (15 minutes: 110.5 to 64.3 MB private,
  9.37 to 1.25 MB/s).
- **Calculated readings.** 32 sums of 8 inputs on keys, against the same
  deck on plain readings (calc32-base, both 1.8): CPU 0.31 to 0.45%,
  private bytes 33.8 to 43.3 MB, allocation 0.74 to 1.22 MB/s.
- **Remote PCs.** Two synthetic remote PCs, one frozen, with four keys,
  against Remote off (both 1.8): CPU 0.29 to 0.32%, private bytes
  +1.1 MB, two more handles.
- **Open question.** On the live sweep (555 keys), 1.7.1 holds 68.6 MB
  private and 1.8 holds 105.2 MB, the same in both runs of each. On the
  synthetic sweep (600 keys) the two hold 99.6 and 101.6 MB. I have not
  found the cause. It is the first thing to look at before the soak.
  Update: answered in "memory follow-up" above. It is V8's young
  generation, which 1.8 grew sooner because it allocated more per key;
  after the fix the live sweep holds 70.8 MB against 68.7 for 1.7.1.
- **`npm run e2e:load` passes for both builds**
  (`HWINFO_E2E_PLUGIN_DIR=<extracted 1.7.1> LOAD_SOAK_SEC=60`, then the
  checkout). RSS peaked at 95.6 MB for 1.7.1 and 130.9 MB for 1.8, against
  the 300 MB gate.

**Not measured here, owed on hardware or by the owner.**

- Stream Deck app CPU and working set for each strip layout, for
  independent dials and for each look. This uses the 1.7.1.0 hand method
  (`--runinbk`, 100 s settle, 60 s, two passes reversed) and restarts the
  app, so it is the owner's run.
- Physical + and + XL behavior: slice seams, input latency, slice-update
  skew, data age and recovery. The harness measures none of latency,
  skew or age.
- The installed package: the candidate pack installed by the app, running
  on the app's Node 20.
- A soak with Trend windows and a strip visible, with one HWiNFO restart,
  one app restart and one sleep inside the window. The 1.7.1 exemption
  does not cover the new history, remote and scheduling paths.
- A two-machine run with real HWiNFO Remote.
- Variance from the app's background work between runs.

### 2026-10-24: 1.7.1.0, soak scope and what the dial looks cost the app

**Soak scope.** The runbook asks for a hardware soak when a release
touches `native/hwsm` or the poller. `git diff v1.7.0 -- native
src/poller.ts src/hwinfo` is empty for 1.7.1.0, so the rule does not
apply. This records what ran anyway, on the 1.7.0.2 preview (#51 and #52
with Glass, Outline and Clear; pack `d63ccf1a…`), and why the two changes
made after it did not start a new one.

| Run | Value |
| --- | ---: |
| Soak 3, `release/bench-1.7.0.2/soak-1.7.0.2-20261016-0659.csv` | 11.8 h, 709 samples, one PID |
| RSS / private bytes slope, soak 3 | +0.03 / +0.08 MB/30 min |
| Private bytes plateau, soak 3 | 64.4 MB from the first hour |
| Field run, no sampler (the plugin PID's own counters at the end) | 2026-10-19T18:02Z to 2026-10-24T04:43Z, 106.7 h, one PID |
| Private bytes / handles at the end of the field run | 64.9 MB / 177 |
| CPU over the field run | 805 s, 0.21% of one core |
| Log over the field run | 1 WARN, 0 ERROR |

During the field run four + XL dials drew Outline over a touch strip
picture. The one WARN is HWiNFO closing at 2026-10-23T00:10Z; the plugin
reopened shared memory when it came back at 00:15Z, with no restart. Both
decks disconnected and reconnected six times overnight (the app's device
sleep; the PC did not sleep). The run ended when the Stream Deck app was
quit and started again at 04:43Z, and the plugin came back in 15 s.

Made after these runs: **Tint**, whose face is the Outline face for the
same inputs plus one flat paint (pinned by `test/dial-background.test.ts`;
both paints ran in the soaked bytes), and **Words in the accent color**,
which changes text fills only. Neither adds a timer, cache, handle or
per-frame allocation beyond the one SVG string the composer already builds
for each changed frame, so neither moves what a soak measures. What they
can move is the work the Stream Deck app does to draw a face, measured
next.

**App cost per look.** Stream Deck 7.6.0.23012 (Qt 6.11.1) on this PC, the
1.7.1.0 candidate installed, six Sensor Dials on the + XL over the same
1200 x 100 strip picture, Midnight, the same six views and readings, and
no keys on the page; only the Background differs. Each run starts the app
in the background (`--runinbk`, no window), waits 100 s (the app spends
about 70 s near a full core after every start), then reads the app's and
the plugin's own CPU time over 60 s. Two passes, the second in reverse
order. Raw rows: `release/bench-1.7.1/app-cpu-per-look-20261023.csv`.

| Look | StreamDeck.exe, % of one core (pass 1 / 2) | Plugin, % of one core |
| --- | ---: | ---: |
| Theme | 5.5 / 2.6 | 0.18 / 0.05 |
| Glass | 6.8 / 5.5 | 0.23 / 0.16 |
| Tint | 8.6 / 9.1 | 0.13 / 0.08 |
| Outline | 6.3 / 4.8 | 0.21 / 0.16 |
| Clear | 7.5 / 6.1 | 0.18 / 0.10 |

Tint measured highest in both passes, at most 9.1% of one core (about
0.3% of this 32-thread machine). The app's own background work moves a
run by about 3 points, as Theme's two passes show, so only Tint's lead is
larger than the noise. The 2026-10-09 entry below has the per-face render
times in QtSvg 6.9.3.

### 2026-10-11: the 1.7.0.0 soak closed clean

`node scripts/soak-monitor.mjs --summary release/soak-1.7.0.0-d26-20261010-1220.csv`.
The subject was the installed 1.7.0.0 candidate under a day of desk
use, sampled from outside the process once a minute. Its
`bin/plugin.js` (`c35a5224…`) is the one the candidate pack
(`0315f978…`, 380,443 B) carries. Two settings-panel updates landed
inside the window (panel builds 1.7.0.0-d27 and -d28, at
2026-10-10T20:01Z and 20:15Z) as file copies with the plugin running,
so one PID carried the whole window, and the install now matches that
pack file for file.

| Soak | Value |
| --- | ---: |
| Window | 2026-10-10T19:20:07Z to 2026-10-11T19:21:00Z (24.0 h, 1443 samples) |
| RSS slope, longest same-PID run (1443 samples, PID 3192) | +0.01 MB/30 min |
| Private bytes slope, same run | +0.02 MB/30 min |
| RSS, start to close | 51.2 MB to 50.9 MB (min 45.2, max 53.1) |
| Handles | 191 to 191 (max 191) |
| Avg CPU, same run | 0.21% |
| Stream Deck restarts | 0 |
| Plugin restarts / HWiNFO-absent samples | 0 / 0 |
| New log WARN / ERROR lines | 0 / 0 |
| Sampling gaps over 90 s | 0 |

Both slopes sit far inside the 1 MB/30 min gate. A local test run
started a second `plugin.js` for two samples (2026-10-10T19:35Z and
19:36Z); the sampler stayed on PID 3192 throughout.

No HWiNFO restart, Stream Deck restart or sleep/wake fell inside this
window, so a follow-up window on the same installed bytes
(`release/soak-1.7.0.0-d28-20261011-1236.csv`, 2026-10-11T19:36Z to
19:51Z) took all three at the desk:

- **Stream Deck restart**, 19:44:47Z: plugin PID 3192 to 89788, and
  the new plugin opened shared memory in its first second.
- **HWiNFO restart**: HWiNFO quit at 19:45:04Z. The plugin held values
  for 13 s, then logged HWiNFO as not running. HWiNFO started again at
  19:45:20Z, and the plugin logged one busy-mutex WARN while it came up.
  It reopened 8 s after HWiNFO returned and took HWiNFO's startup layout
  growth in place.
- **Sleep**: S3 from 19:46:39Z for about two minutes (a 176 s sampling
  gap). PID 89788 kept running and logged no WARN or ERROR after resume.

The window's two WARN lines are the two HWiNFO-restart states above;
it logged zero ERROR. Rows 11 to 13 of `native/hwsm/TESTING.md` cite
this run.

### 2026-10-09: dial backgrounds (issue #41), what an outline costs to draw

Harness: the Stream Deck app's own QtSvg 6.9.3 DLLs (read-only copies)
called from Node through koffi. One pass parses a face (a QSvgRenderer
from its bytes) and renders it into a transparent 200 x 100 ARGB32 image.
The faces come from `composeDialSvg` on the 1.7.1 branch: one reading at
normal, warn and critical; three rows with the context line on top and at
the bottom; two rows with trends and with wrapped labels; and the
**Start HWiNFO**, rotate-to-pick and **Sensor missing** faces, each in Void
and Paper, Theme text, Tahoma and Segoe UI. Each background ran in its own
process with the Theme faces interleaved pass by pass, pinned to one core
at High priority: 3 runs on three cores, 5 rounds of 40 passes per face
after 10 warm-up passes. A cell is the median of the three run medians; a
ratio is the median of the three per-run ratios to the Theme face drawn in
the same process. This is not the app's own frame loop and not the device;
the app's CPU with six dials is still to be watched on the + XL.

| View | Theme | Glass | Outline | Clear |
| --- | --- | --- | --- | --- |
| One reading | 0.10-0.14 ms | 1.10-1.13x (0.14-0.16 ms) | 2.13-2.84x (0.23-0.32 ms) | 0.90-0.95x (0.09-0.10 ms) |
| Three rows | 0.20-0.25 ms | 1.00-1.04x (0.25-0.26 ms) | 1.97-2.41x (0.41-0.50 ms) | 0.91-0.92x (0.18-0.19 ms) |
| Two rows | 0.20-0.40 ms | 0.92-1.03x (0.26-0.38 ms) | 1.47-2.34x (0.41-0.59 ms) | 0.92-0.95x (0.19-0.30 ms) |
| Status faces | 0.07-0.11 ms | 1.10-1.20x (0.11-0.13 ms) | 2.14-3.08x (0.18-0.23 ms) | 0.84-0.87x (0.06-0.08 ms) |

Theme's own times moved by up to 25% between the three processes, so
compare ratios, not milliseconds across columns. Bytes per face: Theme 462
to 3,213, Glass 909 to 3,532, Outline 1,020 to 2,829, Clear 349 to 3,043.

Why the first outline cost 7 to 13 times Theme, measured on the same
harness during the issue #41 study: every extra copy of a word is a full
text layout (about 16 µs per run), every masked row an offscreen pass (45
to 170 µs), a stroke wider than 1 px goes through the path renderer (7 to
28x), translucent text is drawn as paths (2 to 8x), and a blur costs 4 to
15x. That outline drew each word nine times and put rows in masks.
Outline now draws every word once and grows the finished drawing by 1 px
in one SVG filter pass (a 3 x 3 dilation done across and then down), about
one extra full-face draw whatever the amount of text. No background draws
a mask: the overflow windows a Theme face covers with background-colored
rects stay empty, because every run that could reach one is cut to fit.

Three details measured on the built faces, each against its alternative in
the same process (median over 40 faces): leaving the filter's zero offsets
to their default saved about 6% (pixel-identical); drawing Glass's panel as
a flat two-stop gradient instead of `fill-opacity` saved about 7% (the
panel lands one alpha level stronger, 204 of 255); and drawing its track
ink the same way saved about 2% more, 15% on a two-row face with trends,
where the shaded area is a filled path (pixel-identical).

### 2026-09-24: settings-panel reading picker without a row cap (1.7.0.0 candidate)

Harness: `npx tsx scripts/pi-lab.mjs perf <out.json>`, a headless Chromium
on Linux x64 (Node 22) driving the shipped `sensor-reading.html` against
the simulated Stream Deck host (`scripts/lib/pi-sim.mjs`) with generated
trees of 0, 1, 500 and 5,000 readings, the saved reading placed near the
end. Each run: 3 warm-up queries, then 11 timed queries, each measured
from the input event to the next frame (so ~16.7 ms, one frame, is the
floor); 3 runs per size. Not the Stream Deck app's webview and not live
HWiNFO; the embedded-host timing is a remaining gate.

| Readings | main 2ca44e9 p50 / p95 | rows rendered | candidate p50 / p95 | rows rendered | saved reading visible on open (main / candidate) | open, worst (candidate) |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | 16.8 / 17.3 ms | 0 | 16.8 / 17.2 ms | 0 | n/a | 4.4 ms |
| 1 | 16.6 / 18.0 ms | 1 | 16.8 / 17.7 ms | 1 | yes / yes | 8.2 ms |
| 500 | 15.3 / 21.2 ms | 150 | 16.9 / 21.8 ms | 500 | no / yes | 18.4 ms |
| 5,000 | 20.5 / 28.6 ms | 150 | 17.1 / 26.7 ms | 5,000 | no / yes | 62.6 ms |

The 150-row cap is gone at the same filtering cost: the list is built
once per sensor tree and filtered in place by toggling `hidden`, and
groups off screen skip layout (`content-visibility: auto` with a
per-group size estimate). The target was p95 ≤ 100 ms per query; the
worst open (building 5,000 rows) is 62.6 ms. With no settings panel
visible the plugin builds no preview at all. I keep the raw samples
with my private review records.

The baseline is 1.6.0.0. The 1.7 line lifted the cap on its own before
this picker was merged into it; that intermediate picker was not
measured, and the combined release ships the one measured here.

### 2026-09-20: what a Gadget scan costs as the selection grows

Harnesses: `node --import tsx scripts/gadget-scan-benchmark.mjs` on a
throwaway HKCU subkey (the default is the 39-row sparse fixture of the
2026-09-07 entry; `--rows N` writes N dense rows in the shapes HWiNFO 8.48
writes, five REG_SZ fields a row), and
`node --import tsx scripts/gadget-scan-live.mjs`, which times the same
provider read-only over the key HWiNFO itself is writing (120 scans, 250 ms
apart). Windows x64, Node v24.16.0, the 1.7.0.0 candidate's provider over
the native bridge. A scan runs synchronously on the plugin's one thread,
inside the poll tick.

| Key | Rows | Queries per scan | p50 | p95 |
| --- | ---: | ---: | ---: | ---: |
| throwaway, default fixture | 39 sparse | 1,297 | 5.12 ms | 5.51 ms |
| throwaway, `--rows 500` | 500 dense | 4,524 | 121.9 ms | 123.9 ms |
| throwaway, `--rows 1000` | 1,000 dense | 8,024 | 376.4 ms | 380.0 ms |
| HWiNFO 8.48's own key, rewritten every 2 s | 554 | not counted | 151.8 ms | 158.9 ms |

The live run's slowest scan took 161.2 ms. 1 of its 120 scans was skipped
for an interleave, and no row contradicted itself. The 500 and 1,000-row
numbers were first taken with a scratch script that writes the same rows; a
re-run through `--rows` the same day gave 121.9 / 123.1 ms (500 samples)
and 376.5 / 379.3 ms (`--samples 200`), and the default fixture 5.12 /
5.31 ms.

The query count still follows the 2026-09-07 entry's `1024 + 7N`, but the
time does not scale with it. One query costs more the more values the key
holds. Dividing each p50 above by its query count gives about 3.9 µs a
query on the default fixture (156 values in the key), 27 µs at 2,500
values and 47 µs at 5,000, which is what a by-name lookup that walks the
key's values would give. A scan therefore grows roughly with the square of
the ticked readings, and the 8,192 queries of a full key cannot be priced
from the 39-row number.

This corrects the 2026-09-04 entry and the 1.6.0.0 changelog line that
rests on it. "The cost is set by the bound, not by how many readings are
ticked" was measured with 13 readings ticked and holds only for a selection
that small; the 0.3% and 1.1% of one core are 13-reading figures. With
every reading on my bench ticked (554 rows) a scan takes about 150 ms:
about 15% of the thread at the default 1 s poll and about 60% at the
fastest 250 ms poll. Somewhere between 500 and 1,000 ticked rows a scan
outlasts that 250 ms interval; the poller runs on `setInterval` with a
synchronous tick, so from there the next tick is due as soon as the last
one ends. `docs/data-sources.md` now says to tick the readings that are on
the deck. These are short runs on one machine, not a host-resource budget,
a physical-device result or a soak.

### 2026-09-07: bounded Gadget row validation, synthetic registry

Harness: `node --import tsx scripts/gadget-scan-benchmark.mjs`, Windows x64,
Node v24.16.0, 39 populated sparse slots, 50 warmup scans and 500 measured
scans. Native registry queries and production provider/identity handling
are included. The before run uses the measurement-integrity candidate
before row rereads; subsequent runs include one reread of every row field
and then the numeric precision consistency check. The final run occurred
after the native and Gadget e2e processes finished.

| Measurement | Before | Row reread | Final row and number checks |
| --- | ---: | ---: | ---: |
| Registry queries per scan | 1,141 | 1,297 | 1,297 |
| Mean scan | 4.56 ms | 6.03 ms | 5.15 ms |
| Median scan | 4.51 ms | 5.42 ms | 5.04 ms |
| P95 scan | 4.95 ms | 7.95 ms | 5.78 ms |

These are separate short runs with ordinary system variance. The lower
final timing does not establish that adding numeric checks improves speed.

Query count changes from `1024 + 3N` to `1024 + 7N`. At 1,024 occupied
slots this is 8,192 queries per scan, twice the previous 4,096. The 39-row
result is a short synthetic measurement on this machine, not a 1,024-row
timing result, host-resource budget, physical-device result or soak.
The validation detects observed interleavings and withholds the scan;
it cannot establish atomicity for a writer paused in an intermediate row.
Raw before/after JSON is retained in the worktree's ignored
`release/audit-evidence/sprint-03-scan-{before,after,final-isolated}.json`.

### 2026-09-04: 1.6.0.0 release candidate, and what the Gadget fix costs

`node scripts/perf-report.mjs` against the final release candidate pack
(`0f894cd2…`, 285,205 B; gzip 275,094 B, measured 2026-09-05 03:06Z):
the 2026-08-30 density cut plus the issue #21 Gadget scan fix (#22),
the Configure Sensors guidance (#23), the corrected README and
first-run tip, the 1.6.0.0-3 panel cache tokens, and the custom-list
key parser that keeps a Gadget key whole (found by the release gap
audit; see the soak paragraph below). bin/plugin.js is 185,666 B, ui/ is
244,582 B, and `hwsm.node` builds from the same native source as
1.5.0.0 and 1.5.1.0 (`git diff v1.5.1..HEAD -- native/` is empty; the
CI-built addon is the one that ships). The shared-memory parse path is
unchanged: 8.5 µs mean / 8.7 µs p95 over 548 live readings (1,000
iterations, 255.8 KB region). The afternoon cut of the same day
(`fa305293…`, 284,822 B) measured 8.4 / 10.5 µs on the same path.

The Gadget path is the one that changed, and it is dearer by design.
The old scan stopped at the first missing `SensorN`; the fix walks the
whole 1,024-slot bound on every read, because a missing slot is a
reserved one, not the end of the list (issue #21). On this machine's
real Gadget key (13 contiguous readings, HWiNFO 8.48) the same bench
run against both scans measures:

| Gadget tick (13 readings, 1,000 iterations) | mean µs | p50 µs | p95 µs | alloc/tick |
| --- | ---: | ---: | ---: | ---: |
| 1.5.1.0 scan (stops at the first hole) | 121.8 | 116.6 | 143.3 | 11,137 B |
| 1.6.0.0 scan (whole 1,024-slot bound) | 2,736.5 | 2,694.1 | 2,998.3 | 42,370 B |

Re-measured on the final pack: 2,565.3 µs mean / 2,555.1 p50 / 2,630.2
p95, 42,377 B per tick, the same shape inside run-to-run noise. About
2.6 ms of that is the 1,011 registry queries that answer
ERROR_FILE_NOT_FOUND, so the cost is set by the bound, not by how many
readings are ticked: at the default 1 s poll it is about 0.3% of one
core, at the fastest 250 ms poll about 1.1%, and the shared-memory
path, the default source and the one Auto mode prefers, pays nothing.
(Corrected 2026-09-20: that holds for the 13 readings measured here.
The cost grows with the selection; see that entry.)
Earlier entries carry "n/a" for the Gadget tick because the key was
absent on this machine; this is the file's first before-and-after row
for it.

The soak this release rests on is the 2026-09-02 entry below: 48 h on
the 2026-08-30 pack (`54913122…`), whose runtime differs from this
candidate by the Gadget provider's scan loop (src/hwinfo/gadget-
registry.ts), the custom-list key parser (src/detail/detail-settings.ts:
a Gadget key is `g:<source>:<label>` and carries spaces, and the parser
cut it at the first one, a defect introduced on the density branch and
never released), a poller comment, and three user-facing strings. The
shared-memory poller, the renderers and the native bytes the soak
exercised are the same source; the changed paths are covered by the
24-case provider suite, the Gadget e2e (27 checks; 10 of the original
21 fail against the v1.5.1 scan, and 3 of the 6 custom-list checks fail
against the first-space parser, both proven in isolated worktrees
before the fixes), the PI e2e's Gadget run (8 checks, 6 of them failing
against the old panel parser) and a bench install of this pack.
`perf-report` could not attribute the live plugin process from this
shell (the Stream Deck app's child processes answer the WMI command-line
query with an empty string here), so the process row is not refreshed;
the soak's own samples stand for it.

### 2026-09-02: the 1.6.0.0 soak closed clean

`node scripts/soak-monitor.mjs --summary release/soak-1.6.0.0-20260830-1636.csv`,
the same code path that printed the live summary when the window
closed. The subject was the installed 1.6.0.0 pack (`54913122…`) under
two days of desk use, sampled from outside the process once a minute.

| Soak | Value |
| --- | ---: |
| Window | 2026-08-30T23:34:53Z to 2026-09-01T23:35:00Z (48.0 h, 2884 samples) |
| RSS slope, longest same-PID run (2615 samples, PID 31640) | -0.03 MB/30 min |
| Private bytes slope, same run | +0.03 MB/30 min |
| Private bytes, start to close | 50.1 MB to 61.4 MB (max 67.6) |
| Handles | 207 to 178 (max 207) |
| Threads | 16 to 12 |
| Avg CPU, same run | 0.15% |
| Plugin restarts / HWiNFO-absent samples | 2 / 0 |
| New log WARN / ERROR lines | 0 / 0 |
| Sampling gaps over 90 s | 0 |

Both slopes sit far inside the 1 MB/30 min gate. The two plugin
restarts were two Stream Deck app restarts, the planned one at
2026-08-30T23:37Z (plugin PID 66972 to 31640) and an orderly quit and
relaunch at 2026-09-01T19:10Z that left the plugin absent for two
samples (PID 31640 to 101052; the app log ends that session with
"Application event loop ended (0)", no crash). The RSS column ends at
1.2 MB because Windows trimmed the idle process working set late in
the window; private bytes cannot be trimmed, so they carry the
steady-state judgment. The HWiNFO restart and the sleep/wake the
runbook asks for did not happen inside this window. The machine
rebooted after it (2026-09-02T05:51Z), which restarted HWiNFO and the
app together: the plugin came back with the app at 05:59Z and opened
HWiNFO's shared memory on HWiNFO's own start eight minutes later, zero
WARN and zero ERROR. Sleep/wake stays unexercised on this cut; the
native bytes and the poller are the ones the 2026-07-31 soak covered.
The 2026-09-01 afternoon bench of the SPIKE clone (its own plugin id,
its own process) ran beside the subject and never touched it.

### 2026-08-30: 1.6.0.0 release snapshot, and the soak this tag waits on

`node scripts/perf-report.mjs` against the packed release artifact
(`54913122…`, 284,760 B; gzip 274,616 B). The pack grew about 27.5 KB
over 1.5.1.0, almost all of it ui/ (the tile editor and the Config
section in pi-common.js and pi.css, now 243,821 B); bin/plugin.js is
185,514 B, and `hwsm.node` builds from the same native source as the
1.5.0.0 and 1.5.1.0 releases (`git diff v1.5.1..HEAD -- native/` is
empty; the CI build is the one that ships, and the release workflow
proves it reproducible), so the native behavior is the one the
2026-07-31 48 h soak proved. The
parse path is unchanged: shared-memory tick 8.6 µs mean / 11.3 µs p95
over 521 live readings (1,000 iterations, 242.1 KB region). At
snapshot time the machine's two live plugin processes (retail
1.5.1.0 plus the dev clone) showed 0.16% / 0.01% avg CPU and
46.1 / 40.2 MB RSS after 24.5 h of desk use, the baseline the soak
below compares against. Dense-tile render cost was measured before the
feature shipped; see the 2026-08-03 entry.

The runbook's soak rule does not bind this release (`native/hwsm` and
`src/poller.ts` are untouched since the soaked bytes), but the tag is
held on a 48 h desk-use soak of the installed 1.6.0.0 pack anyway:
`node scripts/soak-monitor.mjs` external sampling into `release/`,
with one HWiNFO restart, one Stream Deck restart and one sleep/wake
inside the window. The summary is the 2026-09-02 entry above.

### 2026-08-11: 1.5.1 soak scope, and why this poller change did not get one

The runbook requires a hardware soak for any release touching the poller,
and 1.5.1 touches `src/poller.ts`, so this entry records the judgment
instead of leaving the rule silently unanswered.

The change is eight lines inside `setIntervalMs`, which runs only when a
global-settings frame changes the interval, never in the tick path.
`tick`, `probeReopen`, `openProvider` and the whole provider lifecycle are
byte-identical to 1.5.0.0, and `git diff v1.5.0..HEAD -- native/` is
empty, so the native bytes a soak exists to prove are the bytes the
2026-07-31 48 h run already soaked (slope -0.01 MB/30 min, handles 196 to
177, 0 WARN 0 ERROR). What the fix changes is which side of that soak the
steady state sits on: before it, a poll-interval change silently dropped
every sparkline ring, so the process held LESS state than a normal
session; after it, the rings behave exactly as they do for a user who
never touches the interval, which is every soaked session to date. The
retained cost is bounded by the ring cap (36 samples per subscribed
reading, measured at about 150 KB for 515 readings in the 2026-07-25
entry).

A 48 h RSS soak is therefore not proportionate here, but the claim the
changelog makes is behavioral and no automated gate covers it end to end
on real hardware, so it was checked live instead: install the pack, show
a sparkline key, change Poll every, confirm the line rebuilds rather than
dying, then restart the plugin with the non-default interval saved and
confirm the first sparkline of the session still appears. Checked live
2026-08-11 on this machine (app 7.4.2, real HWiNFO, Virtual Stream Deck
3): the line cleared and rebuilt within about 10 s of changing Poll
every from 1 s to 250 ms. After an app restart with the 250 ms interval
saved, the log showed the launch order the defect exploited and the
first sparkline of the session still appeared.

Automated coverage added with the fix, both proven red against the
reverted line: a unit leg that drives the real poller singleton and
asserts the ring empties in place while the key stays subscribed, and an
e2e leg that pushes a changed `pollIntervalMs` over the mock socket and
asserts the sparkline polyline returns on the live key. The e2e scenario
guard moved 60 s to 90 s in the same commit: the run already measured
57 to 58 s, so any added leg turned an assertion failure into an
indistinguishable timeout.

### 2026-08-03: dense detail tiles (readings per tile, issue #5 follow-up)

The detail view's tiles can now carry up to four readings, so the two
costs that scale with density got measured before shipping: face
payloads grow (dual/triple/quad SVG vs one reading), and every tile now
redraws when ANY of its readings moves. Harness:
`node scripts/perf-detail.mjs` (8 min per run, mock + XL, live HWiNFO
with 511 readings, 250 ms poll option, the real shipped detail-plus-xl
surface), with `PERF_DETAIL_FILTER="*"` so all 32 reading tiles are
LIVE at every density (source mode leaves most tiles blank when the
first source is small, which is what the 2026-07-29 row measured). The
unfiltered control run reproduced that row (0.04% avg / 0.20% p95,
1.0 frames/s), so the harness line is unbroken.

| Config (filter `*`) | CPU avg / p95 per 15 s | setImage frames | Handles |
| --- | ---: | ---: | ---: |
| density 1 | 0.05% / 0.20% | 5,245 over 490 s (10.7/s) | 215 flat |
| density 2 | 0.09% / 0.41% | 6,380 over 489 s (13.0/s) | 215 flat |
| density 3 | 0.12% / 0.41% | 7,079 over 489 s (14.5/s) | 215 flat |
| density 4 | 0.09% / 0.20% | 7,219 over 489 s (14.8/s) | 215 flat |

Frames saturate near the live-tile count times HWiNFO's ~2 s value
cadence (~16/s on 32 live tiles), not at the 250 ms poll: the tick
gate and byte dedupe still discard everything that did not actually
change, and packing four readings per tile costs at most a doubling of
average CPU against the same page at density 1, with p95 never past
0.41% of one core. Nothing here approaches the 1% line that would have
forced a detail-render cadence floor, so density ships without one.
RSS across each 8-minute window shows the same warmup high-water
pattern the 2026-07-29 entry describes (55-57 start to 61-65 MB end);
the steady-state slope judgment stays with the soak entries, not these
short windows.

### 2026-07-29: the drill-down detail view (1.4.90.0 preview, issue #5)

Two questions: does a dense detail page cost anything at the fastest
poll, and does holding the view leak. Neither harness is perf-report.mjs
because the workload is new; both are in the repo.

Dense page, mock app (`node scripts/perf-detail.mjs`, 8 min): the real
shipped detail-plus-xl surface (32 reading tiles + 4 nav tiles) on a
mock + XL against live HWiNFO (516 readings) at the 250 ms poll option.

| Metric | Value |
| --- | ---: |
| CPU avg / p95 (per 15 s sample) | 0.05% / 0.20% |
| setImage frames after dedupe | 330 over 489 s (0.7/s) |
| Handles | 209 -> 209 |
| switchToProfile calls | 1 (the entry) |

The frame number is the dedupe working: 36 tiles at 4 ticks/s would be
144 potential frames/s, but HWiNFO itself advances about every 2 s and
identical faces are skipped, so under one frame per second actually
crosses the socket. p95 CPU sits far under the 1% line that would have
forced a detail-render cadence floor, so there is none: detail tiles
repaint at the poll rate like every other key.

Held view, real app and hardware (`node scripts/soak-monitor.mjs
--interval 30`, two windows back to back, retail install on the
physical + XL showing the 36-tile detail view at the default 1 s poll):

| Window | RSS slope | Handles | Avg CPU | Restarts | WARN/ERROR |
| --- | ---: | ---: | ---: | ---: | ---: |
| 0-35 min (process start) | +5.28 MB/30 min | 175 flat | 0.03% | 0 | 0 |
| 35-65 min (warm) | +3.71 MB/30 min | 175 flat | 0.17% | 0 | 0 |

The slopes decay, not compound: within the warm window the first half
ran +9.3 and the second half -1.5 MB/30 min, with RSS settling around
47 MB and coming back down (44.1 to 48.1 over the window, max 50.8).
That is heap high-water maturation, not growth: handles never moved,
no restarts, no log noise. The multi-hour steady-state soak of the
kind that gated 1.4.0 (worst +0.11 MB/30 min over 48 h) stays a
final-release gate; these preview windows show where the process
settles, not a leak.

### 2026-07-04 20:21: baseline (v1.0, commit 3d70076)

| Artifact | Bytes | gzip |
| --- | ---: | ---: |
| .streamDeckPlugin pack | 561,887 B | 530,551 B |
| bin/plugin.js | 107,822 B | 32,159 B |
| bin/node_modules (total) | 1,108,849 B (1082.9 KB) | |
|   koffi.node | 1,045,504 B (1021.0 KB) | |
| ui/ | 79,495 B (77.6 KB) | |
| imgs/ | 37,257 B (36.4 KB) | |
| layouts/ + manifest + themes | 3,845 B (3.8 KB) | |

| Plugin process | RSS | Private | CPU | Uptime | avg CPU % |
| --- | ---: | ---: | ---: | ---: | ---: |
| PID 31336 | 30.9 MB | 61.0 MB | 4.6 s | 50 min | 0.15% |

Parse bench (1000 iters, live mapping, region 239.9 KB):

| Path | mean µs | p50 µs | p95 µs | alloc/tick | retained |
| --- | ---: | ---: | ---: | ---: | ---: |
| raw copy (session.read) | 3.3 | 3.1 | 4.4 | | |
| shared-memory tick (516 readings) | 361.2 | 350.2 | 424.7 | 333,116 B | 3,832 B |
| gadget tick | n/a: HKCU\HWiNFO64\VSB absent (Gadget reporting off on this machine; covered by e2e:gadget's synthetic key) | | | | |

Reading: the copy is 3 µs; the other ~358 µs and all 333 KB/tick of garbage
is decode: re-decoding ~516 labels/units (UTF-8 ×2 each) and rebuilding
every Reading object + byKey Map per tick when only the value doubles change.
That is the READER target.

### 2026-07-04 20:29: incremental reader (SnapshotParser)

| Artifact | Bytes | gzip |
| --- | ---: | ---: |
| .streamDeckPlugin pack | 561,887 B (repack pending) | 530,551 B |
| bin/plugin.js | 109,245 B | 32,663 B |
| bin/node_modules (total) | 1,108,849 B (1082.9 KB) | |
|   koffi.node | 1,045,504 B (1021.0 KB) | |
| ui/ | 79,495 B (77.6 KB) | |
| imgs/ | 37,257 B (36.4 KB) | |
| layouts/ + manifest + themes | 3,845 B (3.8 KB) | |

| Plugin process | RSS | Private | CPU | Uptime | avg CPU % |
| --- | ---: | ---: | ---: | ---: | ---: |
| PID 31336 (pre-change binary) | 31.0 MB | 62.5 MB | 5.5 s | 58 min | 0.16% |

Parse bench (1000 iters, live mapping, region 239.9 KB):

| Path | mean µs | p50 µs | p95 µs | alloc/tick | retained |
| --- | ---: | ---: | ---: | ---: | ---: |
| raw copy (session.read) | 3.1 | 2.9 | 4.0 | | |
| shared-memory tick (516 readings) | 5.8 | 5.0 | 10.4 | 466 B | 3,512 B |

**vs baseline: tick 361.2 → 5.8 µs mean (62×, target ≥5× ✓); alloc/tick
333,116 → 466 B (715×, ≈ measurement floor; the noop loop itself reads
~400 B/iter); retained ≈ 3.5 B/tick (noise). ✓**

What changed (`src/hwinfo/reader.ts`): `SnapshotParser` caches the full
skeleton (keys, labels, units, sensors, byKey, Reading objects) per header;
each tick verifies 8 header words + 3 identity words per entry and re-reads
only the four value doubles, in place. Any mismatch ⇒ full rebuild; the
parser lives on the `SharedMemoryProvider`, so an HWiNFO restart (new
session) always rebuilds. Two findings that mattered:

1. `Buffer.readDoubleLE` allocates a HeapNumber per call (not inlined);
   `DataView.getFloat64` is a TurboFan intrinsic: 20× faster, zero alloc.
2. Double field STORES also box; stores are conditional on value change.

Ruling: the gadget reader stays non-incremental. It cannot be benched live
(VSB key absent on this machine, Gadget reporting off) and its cost is
dominated by per-value `RegQueryValueExW` FFI round-trips, not decode;
typical gadget sets are a handful of readings. Covered by e2e:gadget.

Suites after change: lint ✓ typecheck ✓ 81 unit ✓ e2e ✓ e2e:resilience ✓
e2e:gadget ✓ (all this session).

### 2026-07-04 20:36: footprint

| Artifact | Bytes | gzip |
| --- | ---: | ---: |
| .streamDeckPlugin pack | 549,743 B | 520,365 B |
| bin/plugin.js | 108,573 B | 32,242 B |
| bin/node_modules (total) | 1,061,344 B (1036.5 KB) | |
|   koffi.node | 1,045,504 B (1021.0 KB) | |
| ui/ | 79,495 B (77.6 KB) | |
| imgs/ | 37,257 B (36.4 KB) | |
| layouts/ + manifest + themes | 3,823 B (3.7 KB) | |

**Pack 561,887 → 549,743 B (−12,144 B, −2.2%) with zero behavior change**
(lint/typecheck/81 unit/e2e/resilience/gadget all green after the trim; the
vendored runtime was smoke-tested by loading kernel32 through it).

KB won, per change:
- koffi vendor trim −47,505 B raw (1,108,849 → 1,061,344): runtime loads
  ONLY koffi/index.js → src/koffi/index.js → src/koffi/src/static.js →
  @koromix/koffi-win32-x64 (verified by require.cache/import tracing); the
  CJS twins, worker-thread `indirect` entry, index.d.ts and trampolines.cjs
  never load in a pure-ESM plugin. Filter lives in scripts/copy-koffi.mjs.
- terser passes:2 + comments:false −672 B raw on bin/plugin.js.
- manifest: dropped `Nodejs.Debug: "enabled"` (debug artifact in release;
  the inspector port has no place in a shipped pack).

Irreducible rulings (numbers, not vibes):
- **koffi.node 1,045,504 B (443,817 B in-pack)**: 79% of the pack. Trimming
  requires rebuilding the N-API binary from source; the no-user-toolchain
  ruling stands (koffi over node-gyp). Irreducible.
- **marketplace PNGs 34,702 B**: lossless re-encode (sharp, zlib 9 +
  adaptive filtering) comes out BIGGER (10,420 → 12,100; 24,282 → 26,366):
  already optimally compressed. Palette quantization saves ~47% but is lossy
  (max channel delta 113); rejected, listing images must stay exact.
- **ui/sdpi-components.js 55,823 B**: Elgato's PI component library, keep
  ruling stands. (Superseded 2026-11-08: the panels load ui/pi-client.js.)
- **ui/pi-common.js 11,651 B (2.8 KB in-pack)**: our readable PI source;
  minifying would save ~1.3 KB packed at the cost of a second build
  pipeline. Not worth it.
- **action/category SVGs 2,555 B total**: minification would win < 1 KB
  raw. Not worth it.
- ws is bundled exactly once and the SDK is ESM (tree-shaken); no duplicate
  to remove. No sourcemaps in release builds (watch-only).

| Plugin process (new binary, fresh launch) | RSS | Private | CPU |
| --- | ---: | ---: | ---: |
| PID 25404 | 36.4 MB | 54.3 MB | 0.1 s @ 1 min |

### 2026-07-04 21:15: memory / hangs

**RSS soak: PASS.** Live 12-key page (deck 20GBL9901, page 791A7BC8…),
1 s poll, new binary (PID 25404), sampled every 5 min for 35 min:

| local time | RSS MB | private MB | CPU s |
| --- | ---: | ---: | ---: |
| 13:37 | 36.71 | 54.88 | 0.2 |
| 13:42 | 37.51 | 55.52 | 0.3 |
| 13:47 | 38.99 | 57.07 | 0.5 |
| 13:52 | 38.61 | 56.30 | 0.6 |
| 13:57 | 38.77 | 56.88 | 0.9 |
| 14:02 | 39.65 | 57.90 | 1.0 |
| 14:07 | 37.52 | 57.75 | 1.2 |
| 14:12 | 33.18 | 58.09 | 1.5 |

Linear RSS slope: **−1.6 MB/30 min** (target < +1 MB/30 min). RSS peaked
at 39.65 MB and *fell* to 33.18 (GC compaction); no monotonic growth.
Heap stability: gc→gc retention in the 1,000-tick bench is 3.5 KB total
(≈ 3.5 B/tick, measurement noise). CPU over the soak: 1.5 s / 35 min =
**0.07 %** vs the 0.23 % baseline (3.2× less).

Leak-suspect audit: sparkline history capped at 36 samples with shift();
the dial keeps no history; theme-store listeners are a Set populated once
per singleton action class (bounded at 2); per-key state (incl. lastSvg) is
deleted on willDisappear; the poller closes its provider when refs hit 0.

**Zero orphans: PASS.** `npm run suite:full` (scripts/hygiene.mjs) runs
e2e + e2e:resilience + e2e:gadget + contact-sheet + marketplace-shots +
pi-harness/capture-pi and diffs all node.exe/chrome.exe processes
before/after: `new: 0 (0 ours, 0 unrelated)` on both post-fix runs. Bugs it
caught and their fixes: capture-pi held its CDP socket open (every run hung
60 s until a watchdog that also leaked the chrome tree; socket now closed
in finally, watchdog kills the tree, plus a pi-capture-profile sweep for
chrome children that re-parent past `taskkill /T`); pi-harness orphaned its
plugin child on Windows kill() (TerminateProcess skips signal handlers;
now takes "exit" on stdin like fake-hwinfo).

**Clean shutdown: PASS**, proven both ways:
- e2e (hard checks, now part of `npm run e2e`): zero frames within 3 s of
  every action disappearing; poller logs "Stopped (no visible actions)";
  the plugin process **exits by itself** when the app socket closes;
  nothing left holding the event loop.
- Live: `Stop-Process -Name StreamDeck` → 0 plugin node processes
  (verified twice, before and after the reader/footprint changes);
  relaunch → exactly one attributed plugin process.

### 2026-07-04 21:15: DONE (v1.1 before/after)

| Metric | v1.0 baseline | v1.1 | Δ |
| --- | ---: | ---: | --- |
| parse tick (mean, 516 readings) | 361.2 µs | 5.8–6.7 µs | **54–62× faster** (target ≥5×) |
| alloc/tick | 333,116 B | 466–993 B | **≈ measurement floor** |
| retained per 1,000 ticks | 3,832 B | 3,512 B | flat (noise) |
| .streamDeckPlugin pack | 561,887 B | 549,749 B (re-measure at DONE; the 20:36 footprint entry logged 549,743 B) | −12,138 B, zero behavior change |
| bin/node_modules on disk | 1,108,849 B | 1,061,344 B | −47,505 B |
| live CPU (12-key, 1 s poll) | ≈0.23 % | 0.07 % | 3.2× less |
| RSS soak slope | (unmeasured) | −1.6 MB/30 min | PASS < 1 MB/30 min |
| orphans after full suite | (unmeasured) | 0 | PASS, gated by suite:full |

Every FOOTPRINT remainder is ruled irreducible above (koffi.node without a
toolchain; PNGs already optimal; sdpi-components keep, superseded
2026-11-08). Parse path is
incremental with full-rebuild invalidation on any header/identity change.
Suites at DONE: lint ✓ typecheck ✓ 81 unit ✓ suite:full (e2e ×3 + all
screenshot pipelines) ✓ zero orphans ✓.

### 2026-07-04 22:25: every-sensor load test (npm run e2e:load, v1.1.0)

One key context for EVERY live reading (518) + 8 dials, 250 ms poll,
12 appear/disappear churn waves (~260 contexts each) with settings variants
and dial rotations, 45 s full-visibility soak, then idle + shutdown proofs:

| Check | Result |
| --- | --- |
| every reading rendered (518 contexts) | PASS: 518 first frames |
| all 8 dials rendered feedback | PASS |
| invalid frames | 0 |
| churn survival | PASS: 6,622 frames during churn |
| RSS under 518-context 250 ms load | 128.0 → 128.7 MB peak (+0.7 MB over soak; 300 MB limit) |
| poller idle after mass disappear | PASS: 0 late frames |
| self-exit on socket close | PASS: exit 0 |

Total: 7,278 key frames + 250 dial feedbacks, zero invalid. The load suite
is part of `npm run suite:full` (45 s soak variant). On-device coverage:
two injected "HWiNFO test" pages on the live deck hold one key per sensor
source (all 21) across all seven themes with threshold/°F/stat variants.

### 2026-07-04 18:15 to 21:15: competitor comparison entries (removed 2026-07-25)

Four entries here compared this plugin against two rival HWiNFO plugins
measured on 2026-07-04: page-cycling CPU/RSS in the real app, a 30-key
headless sweep, cold-start timing, and the benchmark teardown. I removed
them in the 1.4.1 honesty pass. They recorded no version for either rival,
the comparison harness was never committed to this repo, and the teardown
note pointed at pack URLs and a session ledger that are not in the repo
either, so nobody, including me, can rerun or verify those numbers today.
The claims about this plugin's own behavior that they illustrated stand on
what the repo itself proves: the poller stops when no Sensor Reading key or Sensor Dial is
visible (`src/poller.ts`, logged as "Stopped (no visible actions)") and
first-frame rendering is covered by the e2e harness. One finding from that
session survives as its own entry below: the 21:40 parent-liveness
watchdog, which hardened this plugin regardless of what it was compared to.

### 2026-07-04 21:40: 1.1.1.0 parent-liveness watchdog

Hardening from the benchmark finding: an unref'd 30 s interval probes the
parent PID (signal 0); if the Stream Deck app dies without its job-object
teardown, the plugin exits instead of polling for nobody. Proven: ephemeral
parent spawned the built plugin (1.5 s check interval), key visible and
rendering, parent died → plugin self-exited within one interval; 8 s
survivor check clean. Ruling: socket-close-while-parent-alive still lingers
by design; that state only occurs during app-initiated restarts, where the
app kills the process itself. All suites green (96 unit, e2e ×3, load).
Pack 1.1.1.0: 554,076 B, SHA d710959… (+94 B for the watchdog).

### 2026-07-09 01:15: Stream Deck + XL hardware day (42 live actions)

First run on real Stream Deck + XL hardware (20GBX9901, DeviceType 13,
9×4 keys + 6 encoders, fw 1.0.2.2, app 7.4.2). Validation profile filled
the whole device: 36 sensor keys (all 7 themes, sparklines, warn/crit
alert keys, edge-case screens) + 6 touchscreen dials, all live on shared
memory at the default 1 s poll. Plugin debug log confirmed willAppear for
all 36 key coordinates (0,0–8,3) and all 6 encoder columns; zero
errors/warnings.

Live process while driving the full 42-action device (45 s window,
TotalProcessorTime delta): **0.1 % CPU, 42.6 MB RSS**. Renders stay
frame-deduped (identical SVG skipped before send). Ruling: the 12-key
numbers hold at 3.5× the action count; no render dirty-check needed at
this scale (the remaining pre-compose skip would save single-digit µs per
tick against a 0.1 % budget).

### 2026-07-10 03:27: control presets + capability registry pass

The gesture router, control presets, per-reading session stats, hidden-state
cache, HWiNFO Control action, capability registry, recorder and diagnostics
landed together; measuring for regressions against the entries above.

Pack: **571,421 B** (554,076 B at 1.1.1.0; the delta carries the new action,
its settings panel and the preset/gesture code). plugin.js 144,189 B raw,
42,924 B gzip. Parse bench unchanged: shared-memory tick mean 6.5 µs over
516 live readings (was 6.5 µs class before), raw copy 3.5 µs.

This build's runtime, from the load e2e (516 keys + 8 dials at 250 ms poll,
soak + churn): **RSS growth +0.0 MB over the soak window**, 0 late frames
after mass disappear, clean self-exit, zero orphans in suite:full's process
sweep. The per-tick additions (per-reading stat folding for current +
rotation-set members, threshold unit checks) are O(set size) map operations
against a 6.5 µs decode; nothing measurable moved. Note: the snapshot
table's "plugin process" row samples the machine's installed release, not
this working tree; this build's numbers are the load-e2e ones above.
Ruling: no material CPU or RSS regression.

### 2026-07-16 18:00: 1.3.0.0 (bar/ring gauges, data units, text colors, quiet sections)

Measured with `node scripts/perf-report.mjs 1.3.0.0` AFTER `npm run pack`,
so the pack row is the shipping 1.3.0.0 artifact (SHA 863fe0bb…).

| Artifact | Bytes | gzip |
| --- | ---: | ---: |
| .streamDeckPlugin pack | 583,133 B | 551,595 B |
| bin/plugin.js | 154,964 B | 46,826 B |
| bin/node_modules (total) | 1,062,461 B (1037.6 KB) | |
|   koffi.node | 1,045,504 B (1021.0 KB) | |
| ui/ | 143,038 B (139.7 KB) | |
| imgs/ | 33,750 B (33.0 KB) | |
| layouts/ + manifest + themes | 5,031 B (4.9 KB) | |

Pack 571,421 → 583,133 B (+11,712 B vs the 1.1.10-era preset build; the
delta is the gauge/measure/text-color modules in plugin.js, 144,189 →
154,964 B raw, and the sectioned settings panels in ui/; repacked after
a one-line PI help-string sync, 583,072 → 583,133 B). koffi stays
aboard at 1,021 KB; the hwsm swap is staged for the next release
(internal design note).

| Plugin process | RSS | Private | CPU | Uptime | avg CPU % |
| --- | ---: | ---: | ---: | ---: | ---: |
| PID 13604 | 46.5 MB | 65.0 MB | 45.8 s | 425 min | 0.18% |

The live-process row sampled the dev-junction `bin/plugin.js` launched at
~10:55 with the morning presentation-pass bundle (pre ring-stroke edit),
driving the full live deck for 7 hours, NOT the artifact packed above;
this build's own runtime numbers are the load-e2e ones below.

Parse bench (1000 iters, live mapping, region 241.7 KB):

| Path | mean µs | p50 µs | p95 µs | alloc/tick | retained |
| --- | ---: | ---: | ---: | ---: | ---: |
| raw copy (session.read) | 3.6 | 3.0 | 3.7 | | |
| shared-memory tick (520 readings) | 6.9 | 5.8 | 11.6 | 470 B | 3,512 B |
| gadget tick | n/a: HKCU\Software\HWiNFO64\VSB absent (Gadget reporting off on this machine; covered by e2e:gadget's synthetic key) | | | | |

Tick 6.5 → 6.9 µs mean against 520 readings (was 516): parse-path noise,
same class since the incremental reader. Render-path ruling: bench-parse
never executes gauge.ts, measure.ts or text-colors.ts (it stops at the
decoded snapshot), so the 1.3 render additions are judged by the compose
path under load instead. This session's suite:full (ALL GREEN, ZERO
ORPHANS) ran e2e:load against this working tree with gauges and text
colors live: 520 key contexts + 8 dials at 250 ms, 520 first frames, 0
invalid frames, 3,956 frames through 12 churn waves (~260 contexts each),
45 s soak RSS 130.2 → 130.3 MB (**+0.1 MB**), 0 late frames after mass
disappear, clean self-exit. computeGauge is O(zones) arithmetic and
resolveTextColors a palette lookup, both per-render not per-tick, and the
load numbers show no measurable cost. Ruling: no CPU or RSS regression;
pack growth accepted and staged to shrink ~380 KB at the hwsm swap.

### 2026-07-22 04:32: hwsm bridge lands (koffi out), adaptive labels + bottom-zone + badge fixes

| Artifact | Bytes | gzip |
| --- | ---: | ---: |
| .streamDeckPlugin pack | 191,087 B | 186,160 B |
| bin/plugin.js | 157,823 B | 47,956 B |
| bin/node_modules (total) | 0 B (0.0 KB) | |
| bin/hwsm.node | 113,664 B (111.0 KB) | |
| ui/ | 145,075 B (141.7 KB) | |
| imgs/ | 33,750 B (33.0 KB) | |
| layouts/ + manifest + themes | 5,031 B (4.9 KB) | |

| Plugin process | RSS | Private | CPU | Uptime | avg CPU % |
| --- | ---: | ---: | ---: | ---: | ---: |
| PID 11960 | 46.8 MB | 59.8 MB | 0.8 s | 4 min | 0.33% |

Parse bench (1000 iters, live mapping, region 238.5 KB):

| Path | mean µs | p50 µs | p95 µs | alloc/tick | retained |
| --- | ---: | ---: | ---: | ---: | ---: |
| raw copy (session.read) | 3 | 2.6 | 5.2 | | |
| shared-memory tick (513 readings) | 6.7 | 5.2 | 10.9 | 469 B | 3,512 B |
| gadget tick | n/a: HwinfoError: HWiNFO Gadget registry key HKCU\Software\HWiNFO64\VSB is not present (Win32 error 2): enable Gadget reporting in HWiNFO, or start HWiNFO. | | | | |

Reading: the koffi FFI (1,045,504 B raw, 443,817 B in the pack) is replaced
by hwsm, a purpose-built 113,664 B N-API addon exposing the plugin's exact
11-call Win32 surface (native/hwsm, internal design note). Pack lands
at 191,087 B against the 500,000 B target. The raw copy path holds at ~3 us
(readInto copies into the same reusable scratch RtlMoveMemory filled), so
the swap costs the hot path nothing; ui/ grew with the sdpi vendor and the
four PI panels since v1.0, and bin/node_modules is now empty. The quality
review re-verified the bridge (error-5, quarantine and dlopen paths), added
the bridge-failed status screen and unified the loader's two load paths;
sizes above are the post-review build. VirusTotal on this entry's build of
hwsm.node at the time: 0/70; releases attach each build's own SHA-256 in
`release-native-manifest.json` for anyone re-checking.

### 2026-07-22 19:56: hwsm becomes a capability API (opaque sessions, mandatory mutex)

| Artifact | Bytes | gzip |
| --- | ---: | ---: |
| .streamDeckPlugin pack | 215,713 B | 210,842 B |
| bin/plugin.js | 157,680 B | 47,812 B |
| bin/node_modules (total) | 0 B (0.0 KB) | |
| bin/hwsm.node | 156,160 B (152.5 KB) | |
| ui/ | 145,075 B (141.7 KB) | |
| imgs/ | 33,750 B (33.0 KB) | |
| layouts/ + manifest + themes | 5,031 B (4.9 KB) | |

| Plugin process | RSS | Private | CPU | Uptime | avg CPU % |
| --- | ---: | ---: | ---: | ---: | ---: |
| PID 74428 | 39.1 MB | 52.1 MB | 0.3 s | 1 min | 0.64% |

Parse bench (1000 iters, live mapping, region 239.4 KB):

| Path | mean µs | p50 µs | p95 µs | alloc/tick | retained |
| --- | ---: | ---: | ---: | ---: | ---: |
| raw copy (session.read) | 3 | 2.8 | 3.7 | | |
| shared-memory tick (515 readings) | 5.9 | 4.9 | 10.5 | 395 B | 3,584 B |
| gadget tick | n/a: HKCU\Software\HWiNFO64\VSB absent on this machine (covered by e2e:gadget's synthetic key) | | | | |

Reading: the 11-generic-call export surface is replaced by three capability
calls (getBuildInfo, openSharedMemory, openGadgetKey) returning opaque
type-tagged sessions; no handle, address, or BigInt crosses the boundary
anymore. Every read is now one native transaction: 0 ms mutex attempt,
header re-validation against the session's exact mapped length (checked
arithmetic, 64 MiB bound), copy, release; the mutex became mandatory and
WAIT_ABANDONED/WAIT_FAILED poison the session instead of degrading to an
unguarded read. Cost of all that guarding: none measurable. Raw copy holds
at 3.0 us mean (was 3.0-3.6 across prior entries) because the old path
already took the mutex per read; the new path only adds a 44-byte header
memcpy + integer checks under it. Tick mean 5.9 us vs 6.7 at the previous
entry (noise class), alloc/tick down 469 -> 395 B. The addon grows
113,664 -> 156,160 B for the session/validation logic, a version resource,
CFG + CET, and /Brepro deterministic linking (two clean builds hash
identical: ff72a2ab878f5bfa...); pack lands at 215,713 B, still well under
the 500,000 B target. Gadget reads now reuse one native WCHAR buffer per
provider instead of allocating a Node Buffer per registry value.

### 2026-07-23 03:45: sparkline rings collect for the process lifetime

The 60 s series eviction (shipped since 1.1.6.0) is gone: the poller now
feeds every tracked ring on every fresh snapshot, on screen or not, for as
long as a Sensor Reading key or Sensor Dial keeps the poller alive; with none visible the
poller still stops entirely, and a returning page resumes its line from the
samples it already had. Cost at full
saturation, measured with a 520-ring feed loop over the production
pushSample shape (20,000 iterations, Node 24): 12.2 µs per tick, 0.0012 %
of one core at the 1 s poll and 0.0049 % at the 250 ms floor. Ring count
is bounded by distinct readings ever shown, never by pages or keys
(about 515 publishable on this machine, roughly 150 KB of rings at total
saturation), and the ceiling case equals the standing e2e:load scenario
(520 contexts at 250 ms), green in the same gate. Rings stay
index-spaced: a poll-cadence change still clears them, and history stays
process memory, so a plugin restart starts lines fresh on purpose.

### 2026-07-24 15:35: 48 h hardware soak, preview 2 (1.3.90.0) on the live deck

`node scripts/soak-monitor.mjs --duration 172800 --out release/soak-20260722-1502.csv`,
external observation only at 60 s intervals (monitor PID 80696, exited on
schedule and printed its summary; per-stretch numbers recomputed with
`--summary` over per-PID splits of the same CSV). Window 2026-07-22T22:02:00Z
to 2026-07-24T22:08:00Z: 48.1 h, 2,887 samples, zero ERROR lines, 17 WARN
lines (every one attributed below), seven plugin restarts and two Stream Deck
app restarts (every one deliberate), one real sleep, one monitor-side
sampling failure.

Soaked bytes: `bin/hwsm.node` sha256 ff72a2ab878f... was byte-identical across
the entire window (deterministic /Brepro build; installs rewrote the file with
the same hash). The release-candidate stretches ran the exact preview 2 pack
(sha256 d1b58dea8905..., GitHub pre-1.4-issue3-2, manifest 1.3.90.0,
bin/plugin.js d9b327eabb35), installed 2026-07-23T14:17:12Z with the process
up from 14:21:24Z; the stretches before that ran the two dev builds noted in
the events list, carrying the same native addon.

| Stretch (PID, bytes) | Span (UTC) | Hours | RSS slope | Private slope | Handles | Avg CPU | WARN / ERROR |
| --- | --- | ---: | ---: | ---: | --- | ---: | --- |
| 24356, dev (sparkline-lifetime build) | 07-23 03:12 to 14:21 | 11.1 | -0.38 | +0.06 | 203 to 205 | 0.23% | 1 / 0 |
| 35524, preview 2 | 07-23 14:22 to 07-24 02:24 | 12.0 | -0.48 | +0.03 | 212 to 213 | 0.27% | 0 / 0 |
| 81412, preview 2 | 07-24 02:26 to 15:08 | 12.7 | +0.11 | +0.11 | 179 to 180 | 0.22% | 0 / 0 |
| 7816, preview 2 | 07-24 15:09 to 22:08 | 7.0 | -0.19 | -0.04 | 179 to 178 | 0.18% | 0 / 0 |

Slopes are MB/30 min, least squares per same-PID stretch (mixing PIDs would
fake a negative slope). Gates: RSS slope under +1 MB/30 min on every stretch
of 6 h or more: PASS, worst is +0.11. Private-bytes slopes match RSS: PASS.
Handles drift at most 2 inside any stretch, and the last stretch ends net
negative: PASS. CPU 0.18 to 0.27% lifetime average per stretch with no upward
trend across consecutive stretches; the 0.07% precedent above was v1.1
over a 35 min window, while these builds keep sparkline rings for the
process lifetime (03:45 entry; the poller still stops with nothing
visible) and drove the full Stream Deck + XL day and night, so the
comparable precedent is the 7 h live-deck 0.18%
(2026-07-16 entry): PASS. The four sub-6-h dev stretches (74428 3 min, 72260
2.7 h, 41696 33 min, 70144 1.8 h) sat under heavy local suite activity and
are below the gate floor; their endpoint deltas are unremarkable.

Preview 2 total: three stretches, 31.7 h, 1,903 samples, zero WARN, zero
ERROR, and a plugin log silent between startup lines.

Events, every one timestamped and attributed:

- 07-22 22:05Z pid 74428 to 72260: deliberate restart validating the
  monitor's own restart detection at soak start.
- 07-22 22:26 to 23:14Z, 10 WARN inside pid 72260: capability-API
  final-review suites; e2e harness plugins log WARN into the linked plugin's
  logs directory, excluded by timestamp per the runbook.
- 07-23 00:35 to 00:47Z, 6 WARN plus log rotations, then 00:50Z pid to
  41696: layout-change-fix gate suites, then that build's deploy.
- 07-23 01:23Z pid to 70144: unit-corridor plus in-place-reopen build
  deploy (commits landed 01:22:41Z).
- 07-23 03:12Z pid to 24356: sparkline-lifetime build deploy (8ec6f0b,
  committed 03:11:46Z).
- 07-23 03:27Z: real HWiNFO restart test (TESTING.md row 12); the single
  03:28Z WARN is the designed staleness warning.
- 07-23 14:05 to 14:25Z: excluded suite window (unit tests, test:native,
  pack for the preview 2 cut); 14:22Z pid to 35524 is the preview 2 install.
- 07-23 18:30Z: one sample row failed monitor-side (powershell exec error
  under system load) and the next two samples never landed; same plugin PID
  and handle count on both sides, working set dipped to 9.9 MB (trim) and
  recovered. Not a plugin event, not sleep.
- 07-24 02:25Z app restart #1 (sdAppPid 29760 to 49796), plugin back
  02:26:00Z as 81412 with a fresh shared-memory session (row 11).
- 07-24 05:59:45Z: real HWiNFO layout growth mid-soak; the poller logged
  "Data source layout changed; reopened in place", no WARN, no error frame.
- 07-24 14:51 to 14:58Z: sleep testing at the desk; the long sleep shows as
  the only true sampling gap (14:53:00 to 14:56:34Z, 214 s) with PID 81412
  continuous across it, device reconnects on each resume, and zero staleness
  WARN: resume beat the 15 s hold window (row 13).
- 07-24 15:08Z app restart #2 (49796 to 26868), plugin back 15:09:00Z as
  7816 (row 11 again).
- Post-window note: the Stream Deck app process ended abruptly at 22:21Z,
  13 minutes after the window closed, leaving no fault record; the plugin
  was idle at the time and exited with it. Outside the window, recorded here
  only so the timeline stays complete.

Verdict: every soak gate PASS with margin. Nothing in 48.1 h of external
observation blocks promoting the preview 2 bytes to 1.4.0.0.

### 2026-07-25 20:56: unit-guard re-measure (1.4.1 fast path)

The 1.4.1 stale-unit fix adds up to 8 unit-word compares per entry to the
fast path (`SnapshotParser.refresh`). Re-measured with the documented
invocation, `node --expose-gc --import tsx scripts/bench-parse.ts`, against
the live mapping (520 readings, region 247,480 B): tick mean 10.5 µs, p50
9.4, p95 13.8; alloc/tick 411 B (measurement floor); retained 3.5 KB across
the 1,000-iteration pass (noise). The pre-guard figure was 5.8 µs mean at
516 readings, so the guard costs about 5 µs per tick, roughly 0.001% of one
core at the 1 s poll, and steady-state allocation stays at the floor.

### 2026-07-29 15:05: adversarial soak (1.4.1 deployed retail build)

First run of the paired soak harness: `node scripts/soak-monitor.mjs
--interval 30` observing the deployed 1.4.1 plugin (stock log level, no
debug env), with `node scripts/soak-adversary.mjs` injecting real faults
against the live stack and `--events` folding its verdicts into the
summary. Window 21:08 to 22:04Z (0.9 h, 113 samples), CSV
`release/soak-20260729-adversarial.csv`, events
`release/soak-adversary-20260729.jsonl`.

All five injected faults survived, 5/5 PASS:

- 6 s and 8 s consistency-mutex holds (inside the 15 s grace): silent
  ride-through, zero log lines, values held, no restart.
- 25 s mutex hold (past grace): degraded to WARN "HWiNFO unavailable
  [busy]", reopened shared memory on its own after release, same PID. The
  1.4.1 busy path proven against the real provider.
- plugin kill: the app restarted it (PID 38272 to 15212), fresh instance
  reopened the source.
- app restart: full stack back (app 22052 to 34044, plugin 22828).

Monitor corroboration: exactly 2 restarts, both within one sample of an
injected kill, none spontaneous; exactly 1 WARN, the provoked busy line; 0
ERROR; 0 HWiNFO-absent samples; handles 176 to 175 (max 189); CPU 0.21%.
RSS 47.3 to 48.0 MB (max 51.3). The +3.70 MB/30 min RSS slope over the
longest same-PID segment (75 samples) is warmup-dominated by construction:
the adversary restarts the process mid-window, so the segment starts at
boot. Steady-state leak behavior is owned by the 48 h soak above (+0.11
MB/30 min); this entry's claim is fault recovery, not slope.
