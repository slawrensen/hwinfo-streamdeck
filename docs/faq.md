---
title: FAQ
nav_order: 10
description: Answers about requirements, data, privacy, installation and everyday use.
---

For setup and source errors, see [Data sources](data-sources.md) or [Troubleshooting](troubleshooting.md).

For version-specific changes, see [What's new in 1.9](whats-new-1.9.md), [What's new in 1.8](whats-new-1.8.md) and [What changed in 1.7](whats-new-1.7.md).

## Platform and requirements

### Does it work on macOS or Linux?

No. The plugin requires **Windows 10 or later, x64**. It reads HWiNFO's local Windows Shared Memory or Gadget-registry interface. macOS, Linux and Windows-on-ARM are unsupported.

### What are the exact requirements?

- Windows 10 or later, x64
- Stream Deck software **6.9+**
- [HWiNFO](https://www.hwinfo.com/download/) (installer or portable) running, publishing on **Shared Memory Support** or **Gadget reporting**

A Stream Deck + or + XL adds [Sensor Dial](sensor-dial.md). Sensor Reading needs display keys; displayless inputs can use HWiNFO Control. See [Hardware compatibility](hardware.md) for tested, simulated and expected support.

### Is this the official HWiNFO plugin? Is it affiliated with REALiX?

No. It's an independent, MIT-licensed project, not affiliated with or endorsed by REALiX/HWiNFO. It's a ground-up TypeScript rewrite inspired by the original Go-based plugin by [@shayne](https://github.com/shayne) (no code shared).

## HWiNFO editions and the 12-hour limit

### Do I need HWiNFO Pro?

**It isn't required, but I recommend it** if HWiNFO runs longer than 12 hours at a stretch. The plugin works best on Shared Memory, and [HWiNFO Pro](https://www.hwinfo.com/licenses/) is the only edition that keeps Shared Memory on with no time limit.

- **HWiNFO free**: Shared Memory Support switches off after **12 hours** and stays off until you turn it back on or restart HWiNFO. Auto can fall back to Gadget if reporting is enabled, then switch back when Shared Memory returns. Saved readings need [explicit links](data-sources.md#link-readings-across-providers) to work across sources; these links are new in 1.7.
- **HWiNFO Pro**: no 12-hour limit. Shared Memory stays on, so keys keep their Shared Memory readings and HWiNFO's min/max/avg without you touching anything. HWiNFO still needs to be running and publishing sensors.

The Gadget registry works as a fallback, with real limits:

- It carries only the readings you tick in HWiNFO.
- It has current values only. Since 1.7 a key set to **Minimum**, **Maximum** or **Average** shows **N/A**; dials still keep their own session range while data arrives.
- It has no producer timestamp, so a steady value can show **Age unknown**.

If you restart HWiNFO at least every 12 hours, the free version with Shared Memory gives the same result as Pro. Commercial use of HWiNFO needs a Pro license either way. I'm not affiliated with REALiX and earn nothing from the link.

### Why did my values freeze / stop updating after about 12 hours?

Check whether the free version's Shared Memory timer expired. It disables sharing after 12 hours of runtime. Other freezes need the [troubleshooting checks](troubleshooting.md#values-are-frozen--not-updating). For timer expiry, what you see depends on your data source:

- **Auto mode** (default): the plugin detects the disabled mapping and tries the **Gadget registry**. Enable Gadget reporting and select its readings, or link each reading to its Gadget counterpart under **Advanced > Reading links** ([reading links](data-sources.md#link-readings-across-providers)). Without links, a key saved on Shared Memory shows `Shared Memory / is off` while the plugin reads Gadget.
- **Shared Memory only mode**: no fallback; keys show `Shared Memory / is off` until you re-enable Shared Memory Support in HWiNFO (Settings → Shared Memory Support) or restart HWiNFO.

After the timer expires:

1. In HWiNFO **Settings → Shared Memory Support**, toggle it back on (resets the 12-hour clock).
2. Enable **Gadget reporting** on the sensors you use, then explicitly [link each reading](data-sources.md#link-readings-across-providers) so its selection survives a provider change.
3. Buy [HWiNFO Pro](https://www.hwinfo.com/licenses/) to remove the limit entirely.

> Since 1.7, Shared Memory shows **Not updating / check sharing** after about 15 seconds without an advancing producer timestamp or observed value evidence, or longer when HWiNFO is set to update less often (since 1.9). Gadget has no producer timestamp: before its first observed change, or after 15 seconds without another, it shows **Age unknown / check Gadget**. A steady registry value does not prove that HWiNFO stopped.

## Data sources

### Which data source should I use?

**Auto** is the default. It prefers Shared Memory, tries Gadget when Shared Memory is unavailable, and switches back when it returns. Saved reading identities need [explicit links](data-sources.md#link-readings-across-providers) to work across providers.

Shared Memory supplies hardware identities, a producer timestamp and HWiNFO statistics, but free HWiNFO disables it after 12 hours; HWiNFO's [license page](https://www.hwinfo.com/licenses/) lists that limit for Shared Memory Support. Gadget exposes only ticked current values and cannot prove freshness from a steady reading.

Choose **Advanced → Connection → Data source** to keep Auto or force one provider. The choice affects **All keys and dials**. See the [source comparison](data-sources.md#shared-memory-vs-gadget-registry).

### I ticked many readings in Gadget but only a few show up. Why?

HWiNFO gives every ticked reading a numbered slot, and a reading that stays ticked but is not being written (one disabled in the sensor window, for example) leaves its slot empty, so the list can carry gaps. Plugin versions before 1.6.0 stopped at the first gap; 1.6.0 reads across them. Update, then press the circular-arrow button beside the **Reading** box (**Reload the sensor list**). Details in [Troubleshooting](troubleshooting.md#only-some-of-the-readings-i-ticked-in-gadget-show-up).

### Why do min / max / avg show N/A?

Because you're reading from the **Gadget registry**, which only exposes the current value; HWiNFO doesn't write min/max/avg to the Gadget registry at all. Versions through 1.6.0 filled those fields with the current value. Since 1.7.0 they are unavailable: historical modes on keys and detail tiles show N/A with an empty value.

This happens when Shared Memory isn't available, most commonly after the free version's 12-hour timeout in Auto mode, or if you've forced `Gadget registry only`. When it's active, the settings panel says so under its header: *Gadget registry: current values only, no min, max or average.* To get real min/max/avg back, re-enable Shared Memory Support in HWiNFO (or use Pro).

> Dials calculate local session statistics from accepted observations on either source. **Age unknown** or another unavailable state replaces the display and resets the session since 1.7; the first live frame afterwards shows **stats reset: data gap** once.

### What's the difference between the key's min/max/avg and the dial's?

They're two different things:

- **Key** (Sensor Reading): the **Value shown** setting and the key-press cycle display **HWiNFO's own** min/max/avg, measured since HWiNFO started (or since you last reset them *inside HWiNFO*). These come from the shared-memory data, so they're unavailable on the Gadget source.
- **Dial** (Sensor Dial): min/max/avg are local, per-reading session statistics. Since 1.7, the dial counts accepted observations once and calculates a sample-weighted average. Ordinary rotation preserves the session; data gaps and changes to the source or reading can reset it. See [session statistics](sensor-dial.md#session-stats-are-the-dials-own-per-reading).

## Sparklines

### Why do my sparklines fill in slowly when a graph starts from empty?

With **Time window** on **Recent samples**, the default, the line holds 36 samples. A window of 1, 5 or 15 minutes draws by time instead ([Time window](sensor-reading.md#time-window)). Collection continues for subscribed readings while a Sensor Reading key or Sensor Dial is visible anywhere. HWiNFO Control keys do not keep polling alive. With no reading action visible, polling stops and the samples stay in memory; returning can append to them. A **Recent samples** line is spaced by samples, so it does not measure the duration of that pause.

Since 1.7, the plugin collects subsecond value changes as well as advancing producer timestamps. It does not count repeated held frames. How quickly the line fills depends on HWiNFO, the plugin's poll interval and the observed changes. With one accepted point every two seconds, 36 samples take about 72 seconds.

A missing or non-finite reading, stale data (once the key shows **Not updating** or **Age unknown**), a source transition or a native-unit/type change clears the affected segment. A read the plugin has to skip because HWiNFO is busy keeps the samples and adds none for the miss. A poll-interval change clears every **Recent samples** line; a pairing edit clears only a segment whose saved key now stands for a different measurement. A plugin restart also starts fresh. See [collection rules](data-sources.md#freshness-and-local-history).

Two more sparkline behaviors:

- Toggling **°C/°F** no longer resets the graph: it stores native values and just relabels.
- A **frozen** HWiNFO holds the line's last shape until the key reports **Not updating**, usually after 15 seconds, instead of flattening it. Then the line is cleared, and it restarts when data resumes.

Changing the plugin's **Read every** interval (Advanced, Connection) *does* clear a **Recent samples** line: its history is index-spaced, not time-stamped. A **Time window** of 1, 5 or 15 minutes keeps its line.

## Performance and resource use

### Does it slow down my PC? How much CPU and RAM?

[PERF.md](https://github.com/slawrensen/hwinfo-streamdeck/blob/main/PERF.md) records the build, hardware, harness and conditions for measurements. These are recorded results from live pages at a one-second poll, not a guarantee for another build or machine:

- **CPU:** 0.22% of one core over a 48-hour run of 1.8 on my + XL and a 15-key Stream Deck (PERF.md, 2026-11-11).
- **Memory:** 64.7 to 68.0 MB private bytes in that run, in hourly means.
- **1.9:** the same as 1.8.0, measured side by side under a mock Stream Deck app: 0.24% of one core with 36 keys and six dials (PERF.md, 2026-12-24).
- **Graphs over time:** the history behind time windows and strip graphs is capped at 2 MiB, plus 768 KiB for Group and Ambient strip graphs. Under the same mock app, a deck with a full 15-minute time window held 64.3 MB private bytes against 67.0 MB on 1.7.1 (PERF.md, 2026-10-25), and a strip with a Group or Ambient graph about 71 MB at 0.48% of one core (PERF.md, 2026-10-27).

Source choice and the number of ticked Gadget readings affect scan cost. Visible keys add rendering work. With no Sensor Reading key or Sensor Dial visible, source polling stops and no source reads happen; the process still maintains its Stream Deck connection.

One poll tick decoding 548 live readings measured **8.5 µs** mean on 1.6.0, the last recorded run (PERF.md, 2026-09-04). Most of the memory is the Node runtime the Stream Deck app hosts plugins in, not the plugin's own data. The native sensor bridge is one 156 KB addon.

### Does it get slower or use more CPU if I add more keys?

There is **one** reader regardless of how many keys and dials are visible. Adding keys adds rendering and host-message work, rather than another source read. The recorded load test used 518 readings plus eight dials at a 250 ms poll; see [PERF.md](https://github.com/slawrensen/hwinfo-streamdeck/blob/main/PERF.md) for its results and limits.

With no Sensor Reading key or Sensor Dial visible, source polling stops. The plugin still maintains its connection to Stream Deck; this is not a claim of zero process CPU or fixed memory use.

### How many sensors / keys can I use?

The plugin puts no limit on how many keys and dials show readings. HWiNFO typically exposes 500+ readings; the picker searches across all of them and lists every match, with no row cap (a 5,000-reading test tree stays responsive). You can place as many keys and dials as your Stream Deck hardware has, and one key isn't limited to one reading: the key's **Readings on this key** setting puts [two](sensor-reading.md#layout-two-readings-on-one-key), [three](sensor-reading.md#layout-three-readings-rows) or [four](sensor-reading.md#layout-four-readings-the-quad-grid) readings on a single key, so a deck can show more readings than it has keys. All of them read from the same single poller. The load test above ran 518 key contexts and 8 dials; PERF.md has its results.

### Can multiple keys show the same sensor?

Yes. Put the same sensor on as many keys as you like; each can have its own **Label on the key**, layout, theme, **Text color**, **Decimals**, **°F**, **Value shown**, **Graph under the value** (sparkline, bar or ring) and thresholds. They all read from the shared poller, so an extra copy adds rendering work, not another source read.

## Alerts, thresholds and colors

### Why is a key amber or red?

It's crossed a threshold you set. In the key's settings:

- **Warn at** → the whole key flips to an **amber** field with black text.
- **Critical at** → a **red** field with white text.

With **Graph under the value** set to **Bar** or **Ring**, those same thresholds also mark muted amber and red zones on the gauge track, escalating toward the alarmed end (the high side normally, the low side when **Alert when the value drops to or below these numbers** is ticked). The zones are fixed landmarks: they show whenever the thresholds are set, crossed or not, so red on the track is not by itself an alert. The field flip is. See [Display: sparkline, bar, ring](sensor-reading.md#display-sparkline-bar-ring).

Alerts always track the **live** value (not the displayed stat: a key showing MAX still colors by the current reading). By default higher is worse; tick **Alerts → Alert when the value drops to or below these numbers** to flip the comparison (for fan RPM, free disk space, etc.).

On a **dial**, the alert colors the number and the range bar's fill, and the rest of the face keeps its theme. On **Ember**, on the **Clear** background, and where a color you chose for the numbers sits close to amber or red, the face or the row is filled like a key's alert face instead. Once you set thresholds, the bar's track also marks the warn and critical bands in dimmed amber and red, so you can see where the trip points sit before the value reaches them. The two **Overview** views (two rows and three rows) have no range bar: there an alerting row shows its **value** in the alert color. See [Sensor Dial](sensor-dial.md).

To disable an alert, clear **Warn at** and **Critical at**. Key alert palettes stay the same across themes. Physical recognition across displays and color-vision differences remains unverified.

### How do I reset a dial's session min/max?

Under **Legacy**, push the dial. Under **Elite**, hold the push for half a second. **A stats reset clears** can widen the reset to the rotation set or every dial; an [HWiNFO Control key](controls.md#the-hwinfo-control-key-action) can also send it. The next accepted sample starts the new session. Data or source changes can also reset sessions since 1.7; see [session statistics](sensor-dial.md#session-stats-are-the-dials-own-per-reading). Reset a key's Shared Memory statistics inside HWiNFO.

## Themes

### Why isn't "Default" the same as Void?

"Default" (called *Deck default* before 1.7) isn't a theme; it's a **link**. It means "this key follows whatever the shared theme is set to," which you set under **Advanced → Shared defaults → Theme**. It happens to *resolve* to Void on a fresh install because Void is the default shared theme, but they're not the same choice:

- Pick the **Void** chip → this key is pinned to Void forever, even if you later change the shared theme.
- Pick the **Default** chip → this key changes whenever you change the shared theme.

In the theme strip the Default chip has a dashed frame and a small link mark before its name, which tell it apart from the preset it currently resolves to; the line above the chips names the resolved theme: *Default (shared: Void)*, or *Void (set on this key)* for a key's own pick.

Also note: **existing installs that predate the theme system stay on Graphite** after updating, not Void, so the shared default you inherit may be Graphite, not the fresh-install Void. That way an update does not change how an existing deck looks. See [Themes](themes.md).

### A per-key theme won't follow my shared theme: why?

Because a per-key pick always wins. The shared **Theme** (Advanced → Shared defaults) only affects keys set to **Default**. If a key has its own theme selected, changing the shared theme won't touch it; pick the **Default** chip on that key to make it follow again. The theme line above the chips tells the two apart: *Default (shared: Void)* follows the shared theme, *Void (set on this key)* is the key's own pick.

## Privacy

### Is my data sent anywhere? Any telemetry?

**No.** No ads, no telemetry, no network requests (the plugin's only connection is the local one to the Stream Deck app). It reads HWiNFO's shared memory / registry **locally** and renders to your Stream Deck. Nothing about your hardware, sensors or usage leaves your machine. It's [MIT-licensed](https://github.com/slawrensen/hwinfo-streamdeck/blob/main/LICENSE); the source is auditable.

### Is the native binary signed? How do I verify what I installed?

The native addon, `bin/hwsm.node`, is **unsigned** and has no Authenticode certificate. A loader error alone does not establish whether a file is damaged, missing or blocked.

For a **GitHub release**, compare the downloaded package with that release's **pack SHA-256**, as shown in [Install](installation.md#github-release). Compare the installed native addon with its **addon SHA-256** for the same version:

```powershell
Get-FileHash "$env:APPDATA\Elgato\StreamDeck\Plugins\com.lawrensen.hwinfo.sdPlugin\bin\hwsm.node" -Algorithm SHA256
```

**Marketplace is a separate channel.** Its package receives DRM and may be a different version; do not apply a GitHub package hash to it or assume identical package bytes. Check the installed version against the channel you used. A checksum identifies bytes; it does not establish safety.

See [SECURITY.md](https://github.com/slawrensen/hwinfo-streamdeck/blob/main/SECURITY.md) for private vulnerability reports.

## Setup and portability

### Can I use the free / portable HWiNFO?

Yes. The free version has the Shared Memory limit described above; [HWiNFO Pro](https://www.hwinfo.com/licenses/) removes it. The portable build also works while HWiNFO is running and publishing sensors:

- Add HWiNFO to Windows autostart yourself if you want the deck populated at login.
- If you see **Access denied**, review the account, session and permissions used to launch HWiNFO and Stream Deck. Matching elevation alone does not guarantee access.

### Do keys survive reboots, HWiNFO restarts, or reordering sensors in HWiNFO?

Yes. On Shared Memory a key stores HWiNFO's **stable identity** for the reading (`sensor-id : instance : reading-id`), not a position in a list; on the Gadget registry, which carries no ids, it stores the source name and reading label as HWiNFO writes them. Unique Gadget names keep working across restarts and reordering. Two ticked Gadget readings that share a source name and label are both withheld while both are ticked (in HWiNFO, untick or relabel the one your key should not show, and the other comes back on its own), and most Gadget selections saved by 1.6.0 keep working after the 1.7 upgrade; see the [identity limits](data-sources.md#enabling-gadget-reporting) for the ones that need a reselection. If a saved sensor genuinely disappears (hardware/driver change, a renamed sensor profile, or a source or reading renamed in HWiNFO while on the Gadget source), the key shows `Sensor missing` and its settings name the reading. The next answer says what to do then.

### I replaced my graphics card. Do I have to set up every key again?

Not on Shared Memory, where the settings offer the new card's reading. Open the settings of one key that says **Sensor missing** and press **Show this instead** beside it: it then shows wherever the old one was saved ([how it works](data-sources.md#replace-a-reading-hwinfo-no-longer-lists)). Do that once for each missing reading. On Gadget, or where nothing is offered, pick the reading again.

### Can I use Stream Deck + dials without HWiNFO Pro?

Yes. Dials can use free HWiNFO through Shared Memory or Gadget reporting. Their local statistics do not require Pro. Gadget still has the [identity and freshness limits](data-sources.md) described above.

### A key says "Access denied": what's wrong?

Windows denied access needed to read the sensor source. The error can come from Shared Memory or the Gadget registry and does not identify which access rule failed. Open the key or dial settings and choose **Copy support report** for support. See [Troubleshooting](troubleshooting.md#keys-show-access-denied) for account, session and privilege checks.

### What do the two-line screens on my keys mean?

They name the observed state and a next step. **Start HWiNFO**, **Shared Memory off**, **Not updating**, **Age unknown** and **Sensor missing** have different causes. Use [Status screens](status-screens.md#key-screens) for the complete wording, or [Troubleshooting](troubleshooting.md) for actions to take. Do not delete and rebuild a key just because the source is temporarily unavailable.
