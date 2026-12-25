---
title: Troubleshooting
nav_order: 11
description: Find an exact status message and the action that can resolve it.
---

Start with the exact message on your key, dial, strip or settings header. HWiNFO must be running locally with **Shared Memory Support** or **Gadget reporting** enabled.

| What you see | Go to |
| --- | --- |
| Start HWiNFO | [Enable the selected source](#keys-show-start-hwinfo) |
| Shared Memory off, often after 12 hours | [Re-enable sharing](#keys-show-shared-memory-off) |
| Not updating / check sharing | [Check freshness](#values-are-frozen--not-updating) |
| Age unknown / check Gadget | [Check HWiNFO and Gadget reporting](#age-unknown) |
| Sensor missing / pick again, or the reading's name | [Check the saved reading](#keys-show-sensor-missing) |
| Access denied | [Collect the access evidence](#keys-show-access-denied) |
| Bridge failed | [Check for a blocked file](#a-scanner-or-smart-app-control-blocks-a-file) |
| On a strip: stale, unavailable, or a name with **not found** | [What a strip says](strip-display.md#show-on-the-graph-bands-and-looks) |

For first-time setup, follow [Get started](getting-started.md).

## How to read a status screen

When a key cannot show a reading, it shows a two-line status message. A dial shows the same first line; its second line can differ. The message names the observed state; it may not identify the underlying cause.

| Key shows | Dial shows | Meaning |
| --- | --- | --- |
| **Start HWiNFO** / check sharing | Start HWiNFO / check sharing | No data from the selected source; in Auto, from neither Shared Memory nor Gadget. HWiNFO is closed, or it is not sharing its sensors. |
| **Source busy** / retrying | Source busy / retrying | The sensor source was busy or changed during a read. The plugin retries automatically on the next poll. |
| **Shared Memory** / is off | Shared Memory off / enable in HWiNFO | Mapping exists but HWiNFO marked it disabled. In Auto, also a reading saved on Shared Memory while the plugin reads Gadget. |
| **Not updating** / check sharing | Not updating / check sharing | HWiNFO has shared nothing new for about 15 seconds, or longer when it is set to update less often. Check HWiNFO and Shared Memory Support; a busy connection can also prevent reads. |
| **Age unknown** / check Gadget | Age unknown / check Gadget | Gadget has no heartbeat. Steady readings look the same as ones a killed or crashed HWiNFO left. |
| **Access denied** / open settings | Access denied / open settings | Windows denied access needed to read the sensor source; the error does not identify which access rule failed. Open settings and choose **Copy support report** for support. Review the Windows account, session and privilege settings of HWiNFO and Stream Deck. |
| **Tick sensors** / in Gadget | Tick sensors / in Gadget | The Gadget registry is present but has no readable sensor rows. In HWiNFO, open Configure Sensors and the HWiNFO Gadget tab; check Enable reporting to Gadget and tick the readings you need. |
| **Pick a sensor** / in settings | Pick a sensor / rotate to pick | No sensor selected on this key/dial yet. |
| **Sensor missing** / pick again, or the key's label or the reading's name | Sensor missing / waiting | The saved sensor isn't in HWiNFO's current output. |
| **Needs x64** / Windows | Needs x64 Windows | 32-bit or Windows-on-ARM: unsupported. |
| **Source error** / open settings | Source error / open settings | The sensor source could not be opened or validated. Open settings and choose **Copy support report** for support. |
| **Bridge failed** / reinstall | Bridge failed / reinstall it | The native HWiNFO bridge (`bin/hwsm.node`) could not load; this does not identify the cause. Reinstall the plugin from its release package. If Windows or security software reports a block, keep that report and the package hash for support. A checksum identifies bytes; it does not establish safety. |
| A dash in place of the number | A dash in place of the number | The reading has no number right now or, on a key with several readings, is missing. For a [calculated reading](data-sources.md#calculated-readings), the list under **Advanced → Calculated readings** says why. |

<a class="image-link" data-image-viewer href="{{ '/assets/img/reading-status-1.7.png' | relative_url }}" aria-label="Enlarge image"><img src="{{ '/assets/img/reading-status-1.7.png' | relative_url }}" width="1360" height="665" loading="lazy" decoding="async" alt="Key and dial faces for three source states: Source busy / retrying on both; Not updating / check sharing on both for Shared Memory; and Age unknown / check Gadget on both for Gadget."></a>

---

## Keys show "Start HWiNFO"

The plugin found no data from the source it reads. With **Shared Memory only** or **Gadget registry only** under **Advanced > Connection > Data source**, it reads that one and never checks the other, so check that setting first. In **Auto** it found neither. Older HWiNFO plugins for Stream Deck showed "Please Launch HWiNFO64" in this state, and forum threads call it "sensors no longer displaying" (that can also be [Shared Memory off](#keys-show-shared-memory-off)).

In order of likelihood:

1. **HWiNFO isn't running.** Start it. If you use the free version, run it in **Sensors-only** mode.
2. **HWiNFO is running but not publishing where the plugin reads.** Open **HWiNFO → Settings** and tick **Shared Memory Support**. On the free version you can instead open **Configure Sensors → HWiNFO Gadget**, tick **"Enable reporting to Gadget"** and then **"Report value in Gadget"** on the readings you want. Enabling reporting alone is not enough: HWiNFO writes nothing to the registry until a reading is ticked, so this screen stays. See [Data sources](data-sources.md).
3. **HWiNFO exited or stopped publishing sensors.** Start it and check Shared Memory Support or Gadget reporting. Minimizing a window is different from exiting the application.
4. **Wrong bitness.** This plugin reads 64-bit HWiNFO. Use `HWiNFO64`, not the 32-bit build, on 64-bit Windows.
5. **HWiNFO just launched.** It may not have published Shared Memory yet. The plugin retries on each poll.
6. **Shared Memory's consistency mutex is unavailable.** The plugin requires that mutex before reading. If the condition persists, check HWiNFO's sharing settings and Windows access. Gadget is an alternative source, but saved Shared Memory selections need explicit links to work on it.

## Keys show "Shared Memory off"

HWiNFO's shared-memory mapping exists but its header is flagged **disabled** (internally a `DEAD` marker). Causes:

1. **Shared Memory Support was turned off** in HWiNFO Settings. Re-enable it.
2. **Free version's 12-hour timer expired.** The free build auto-disables shared memory 12 hours after start and leaves the dead mapping behind. Toggle **Shared Memory Support** off and on to restart the timer, or restart HWiNFO. HWiNFO **Pro** removes the limit entirely.
3. **Use Gadget reporting.** Under **Configure Sensors → HWiNFO Gadget**, tick **Enable reporting to Gadget**, then **Report value in Gadget** for the readings you need. Auto can switch to Gadget and back, but does not match saved readings by name. Select Gadget readings directly or use 1.7's [explicit links](data-sources.md#link-readings-across-providers).

In **Auto**, a key saved on Shared Memory also shows this while the plugin reads Gadget. Turn sharing on again, or press **Link it to a Gadget reading** in the key's settings.

> **Shared Memory only** never falls back. **Auto** can switch providers; reading identity, freshness and available statistics still depend on the selected source.

## Values are frozen / "Not updating"

No Shared Memory producer timestamp or value revision advanced for more than ~15 seconds, or 2.5 of HWiNFO's own polling periods when that is longer (since 1.9; up to 150 seconds). Gadget instead shows **Age unknown / check Gadget** until a value change is observed, and again after 15 seconds without value evidence. A steady reading is not proof that HWiNFO stopped; the registry cannot establish its age. Once either screen shows, sparklines clear and dial sessions end; the first live frame afterwards shows **stats reset: data gap** once. The screen names the source the held values came from, even after a source switch.

1. **HWiNFO's Sensors window was closed or HWiNFO was minimised to tray without sensor polling.** Reopen the Sensors window; HWiNFO must keep polling to update either interface.
2. **Check for the free version's 12-hour timer.** Expiry marks Shared Memory disabled. The plugin shows **Shared Memory off**, or tries Gadget in Auto mode. An unlinked Shared Memory selection shows **Shared Memory off** then too.
3. **HWiNFO itself crashed or hung.** Restart it. On Shared Memory the plugin checks a fresh connection about every 5 seconds while stale; on Gadget the next value change brings the keys back. Both recover on their own.
4. **The machine's clock stepped backwards** (a virtual machine resuming, the first time sync after a boot with a flat CMOS battery, a Windows and Linux dual boot that disagree about UTC). Before 1.5.0.0 that could delay this screen for as long as the correction: elapsed time was measured against the wall clock, so a frozen reading was not reported as frozen. Fixed in 1.5.0.0; on older builds the screen catches up once the clock settles.
5. **Confusing a slow refresh for a freeze.** HWiNFO updates on its own poll cycle (default ~2 s). If **Read every** is shorter than HWiNFO's interval, you'll see the same number repeat between HWiNFO updates; that's expected, not a freeze. An unchanged value with an advancing producer timestamp can still be current.

## Age unknown

**Age unknown / check Gadget** means the Gadget registry has no producer timestamp. Before its first observed value change, or after 15 seconds without another, the plugin cannot distinguish a steady reading from one left by a stopped HWiNFO.

1. Open HWiNFO and confirm the Sensors window is polling.
2. Open **Configure Sensors → HWiNFO Gadget**. Confirm **Enable reporting to Gadget** and **Report value in Gadget** for the reading.
3. Compare that reading in HWiNFO. If it changes there, choose **Check again** in the plugin settings and wait for a poll.
4. For timestamped freshness and HWiNFO history, enable **Shared Memory Support**. Select the reading on that source or configure an [explicit provider link](data-sources.md#link-readings-across-providers).

Restarting the source cannot prove the age of an unchanged Gadget value. Use Shared Memory when that distinction matters.

## Keys freeze, and only closing the Stream Deck app brings them back

Different from **"Not updating"** above: there is no status screen at all. The keys sit on their last reading, the settings panel's **Copy support report** button gets no answer (current versions change it to **Plugin not responding**, and the panel says the plugin is not answering), restarting HWiNFO changes nothing, and closing the Stream Deck app and reopening it fixes it for a while. In the app's own key preview the keys show the plain **HWiNFO 62 °C** action icon rather than live values.

This combination suggests the plugin is not answering the app. It does not by itself identify why. Update to the current release, restart Stream Deck, and keep the plugin log if the problem returns.

<details markdown="1">
<summary>Historical fixes for versions before 1.5.0</summary>

Version 1.5.0 fixed two causes: a parent-process check that could exit when it could not inspect Stream Deck, and a disconnected plugin that could keep running without an app connection. These fixes do not establish the cause of a freeze on a newer release.

On an older build, the parent check can be disabled with the user environment variable `HWINFO_PARENT_CHECK_MS=999999999`, followed by a Stream Deck restart. If Stream Deck crashes, a leftover `node.exe` can then require manual cleanup. Updating is preferred.

</details>

## Keys show "Access denied"

Windows refused access needed to read the sensor source. The error alone does not identify which access rule failed.

Open the key or dial settings and choose **Copy support report** for support. The access error may come from Shared Memory or the Gadget registry.

Review the Windows account, session and privilege settings used to launch HWiNFO and Stream Deck, including any scheduled task that launches HWiNFO. Record those settings with the support report if access remains denied. Matching elevation is not a guarantee that object permissions permit access.

Gadget reads the current user's `HKCU` registry. It cannot read another user's Gadget store, and an available Gadget source does not automatically identify the equivalents of saved Shared Memory readings. See [Data sources](data-sources.md) for explicit pairing and freshness limitations.

## Keys show "Source error"

The plugin could not open or validate the sensor source. This reason covers feed validation failures on either source: a Shared Memory layout that does not validate, or a Gadget registry value that cannot be read as text. Restarting HWiNFO does not repair every one of these cases. In **Auto** mode a Gadget failure shows this screen only while Shared Memory is not running; a Shared Memory mapping that exists but is switched off is reported as **Shared Memory off** instead, and the log then carries that reason.

Open the key or dial settings and choose **Copy support report** for support. Retain the relevant plugin log entry (it starts with `HWiNFO unavailable [invalid]:`) to identify the underlying failure; the support report includes the general reason, not the raw error message.

## Keys show "Sensor missing"

A sensor *is* selected, but it isn't in HWiNFO's current output. The saved identity (`sensor-id : instance : reading-id`) no longer resolves.

**Fix:** if the part was replaced and the plugin reads Shared Memory, open the settings of one key or dial that shows it and press **Show this instead** beside a reading. [Replace a reading HWiNFO no longer lists](data-sources.md#replace-a-reading-hwinfo-no-longer-lists) says how far that reaches and how to take it back. For one key alone, on Gadget, or when no reading is offered, use **Pick another for this key only**.

Causes:

1. **Hardware or driver change**: you added/removed a GPU, drive, or peripheral, or a driver update renamed the sensor.
2. **You renamed the sensor or its reading in HWiNFO** (custom labels change the resolved identity on the Gadget source).
3. **HWiNFO profile / config change**, or the plugin now reads the other source: a Gadget reading while Shared Memory is in use, or a Shared Memory reading with **Data source** on **Gadget registry only**. The two expose different sensor sets.
4. **The sensor simply isn't present yet**, e.g. a GPU that's asleep, or a drive that spun down.
5. **An old Gadget selection with no alias** after the 1.7 upgrade: a label spelled exactly `Reading 0` through `Reading 1023`, any literal tilde (`~`) in the source name or reading label (including a unique name such as `Hot~Spot`), or a key carrying the old `~n` duplicate suffix needs one reselection. An old spelling that now matches two readings also stays unresolved while it is ambiguous. Most 1.6.0 Gadget selections keep working; see [Data sources](data-sources.md#enabling-gadget-reporting).
6. **Two ticked Gadget readings share a source name and label** (1.7). Both are withheld while both are ticked: the key and the settings panel call the reading missing, and the panel's note under **Advanced → Connection** says that names are withheld. A key saved on the first of the two comes back once the second is unticked or relabelled; one saved on a 1.6.0 `~1` copy needs one reselection. See [below](#only-some-of-the-readings-i-ticked-in-gadget-show-up).
7. **Shared Memory reports an ambiguous or ownerless identity** (1.7). Rows sharing the same `sensor-id : instance : reading-id`, or pointing to a missing sensor owner, are withheld. A saved unique identity recovers when the producer repairs it. An older selection carrying a duplicate suffix (`~n`) or an ownerless key (`?:...`) needs reselection once a valid unique reading is available. See [Data sources](data-sources.md#enabling-shared-memory).
8. **A calculated reading that was deleted**, or that came with another computer's settings. It does not come back by itself: press **Pick another reading**. One you make again under **Calculated readings** is a new reading: pick it for the key.

The settings panel tells this apart from HWiNFO being down: the box under its header names the reading HWiNFO no longer lists, or its kind when it has no saved name. While HWiNFO itself is unavailable the panel never calls a reading missing. Either way the reading and every setting stay saved.

A reading that is only away for a while (an HWiNFO restart, a sleeping GPU or drive) shows again by itself. Until then a dial shows **Sensor missing / waiting** and ignores turns, so it stays on your saved pick.

## Picker is empty or shows "No sensors reported"

The settings-panel sensor list is populated live from whatever source is active. The current panel says "HWiNFO publishes no readings right now" in the list, and the message under the panel's header explains why (older versions said "No sensors reported"):

1. **HWiNFO isn't up yet.** Start HWiNFO, then click **Check again** in that message (or the reload button beside the search box, labelled "Reload the sensor list"). **All setup steps** there opens the setup checklist under Advanced, Connection.
2. **On the Gadget source with nothing ticked**: the key shows **Start HWiNFO / check sharing** while HWiNFO is running, because HWiNFO 8.48 creates the registry key only once a reading is ticked. In HWiNFO's sensor window, click **Configure Sensors**, open the **HWiNFO Gadget** tab, tick **Enable reporting to Gadget**, then tick **"Report value in Gadget"** for each value you want. **Tick sensors / in Gadget** means the key is there but holds no rows, which unticking everything can leave.
3. **Data source is set to one provider only**, and that provider has no data (for example **Shared Memory only** after the free version's 12-hour expiry). The message says so, and its **Data source setting** button opens **Advanced → Connection**; set **Data source** back to **Auto**, or enable that provider in HWiNFO.
4. **HWiNFO is running but publishes no readings.** The message says exactly that, with **All setup steps**: enable Shared Memory Support, or tick readings for Gadget as in item 2.
5. **Search filter too narrow.** The list then says "No readings match" with your search. Clear the search box; the list groups readings by source (CPU, GPU, drives…).

<figure class="settings-detail">
  <a class="image-link" data-image-viewer href="{{ '/assets/img/sensor-picker-detail.png' | relative_url }}" aria-label="Enlarge the Reading picker"><img src="{{ '/assets/img/sensor-picker-detail.png' | relative_url }}" width="800" height="784" loading="lazy" decoding="async" alt="Reading search for gpu: a Suggested group with GPU Temperature, GPU Core Load and GPU Power first, then matching readings grouped by sensor, and the reload button beside the search box."></a>
  <figcaption>The reading search with <code>gpu</code> typed. <a data-image-viewer data-image-caption="The settings of a Sensor Reading key with gpu typed in the reading search." href="{{ '/assets/img/sensor-picker.png' | relative_url }}">Full settings panel</a>.</figcaption>
</figure>

## Only some of the readings I ticked in Gadget show up

HWiNFO gives every reading you tick **Report value in Gadget** a numbered registry slot. A reading that stays ticked but is not being written, such as one disabled in the sensor window, keeps its number with nothing in the slot, so the numbering can carry permanent gaps. Unticking a reading leaves no gap: HWiNFO renumbers the rest. Plugin versions before 1.6.0 stopped reading at the first gap: with a hole early in the list only the readings before it reached the picker, the keys and the detail view, and a hole at the very first slot showed **Tick sensors / in Gadget** over a full registry. Since 1.6.0 the plugin reads every published slot. If you still see fewer readings than you ticked:

1. **Update the plugin** to 1.6.0 or later, then click the reload button beside the picker's search box ("Reload the sensor list").
2. **Check the tick itself.** Only readings with **Report value in Gadget** ticked are written, and only while they are enabled in the sensor window.
3. **The scan is bounded.** The plugin reads slots 0 to 1023, far above any set a person ticks by hand; a reading parked above that is not read.
4. **Two ticked readings share a name** (1.7). HWiNFO reports some readings twice under one source name and label, for example a GPU fan once in RPM and once in percent, and a shift-click range ticks both. The registry has nothing else to tell them apart, so both are withheld while both are ticked; the other readings keep working and the plugin log names the two slots. In HWiNFO, untick or relabel the one your key should not show, and the other comes back on its own after two polls; a key saved by 1.6.0 was on the first of the two in HWiNFO's order. Acting on the reading a key was on hands that key to the other, so a key that showed RPM would show percent.

## Plugin shows nothing at all / the action is missing

1. **Actions not visible in Stream Deck.** Look for the **HWiNFO Sensors** category in the actions list; drag **Sensor Reading** onto a key (or **Sensor Dial** onto a Stream Deck + or Stream Deck + XL encoder).
2. **Stream Deck too old.** This plugin requires **Stream Deck software 6.9 or newer**. Update it.
3. **Not on Windows / wrong architecture.** The plugin is Windows x64 only; macOS and Windows-on-ARM are unsupported (you'll see **"Needs x64 Windows"** if it loads at all).
4. **Install got corrupted.** Remove the plugin and reinstall by double-clicking the `.streamDeckPlugin` file, then restart Stream Deck.

## A scanner or Smart App Control blocks a file

The plugin's native addon, `bin/hwsm.node`, reads HWiNFO and is unsigned. A security scanner or Windows can block, quarantine or delete an unsigned file. When `hwsm.node` cannot load, keys show **Bridge failed / reinstall**.

1. **Compare the file with the release.** Run `Get-FileHash` on the installed file and compare the SHA-256 with the one that version's GitHub release publishes; the [FAQ](faq.md#is-the-native-binary-signed-how-do-i-verify-what-i-installed) has the commands and paths. A Marketplace install is a separate package with DRM applied; do not hold it to the GitHub hashes. A matching hash identifies the published bytes; it does not establish safety.
2. **Reinstall from the release package** of the channel you use ([Install](installation.md#install-the-plugin)), then restart the Stream Deck app: **Bridge failed** stays until the plugin restarts.
3. **Report a false positive to the scanner's vendor** if the hash matches and the scanner still flags the file, through that vendor's own submission form. Keep the scanner's report and the hash for support.

I have not tested the plugin under Smart App Control, so I cannot say whether it blocks this file or what it shows when it does.

## A reading shows the wrong unit

Each key/dial has a per-key **°F** checkbox (under **Temperature** in Display). It only affects `°C` readings. If a temperature reads in the wrong unit, toggle that checkbox on the specific key. Sparkline shape is unaffected; it's stored in native units and just relabelled.

Byte quantities and transfer rates follow a separate, shared control: **Advanced → Shared defaults → Data units**, either **Decimal (KB, MB, GB; rates in Mbps)** or **Binary (KiB, MiB, GiB; rates in MiB/s)**. If a drive reading shows MiB where you expected MB, or a network reading shows MiB/s where you expected Mbps, change that setting; it applies to every key and dial at once. Full detail in [Advanced (shared by all keys and dials)](sensor-reading.md#advanced-shared-by-all-keys-and-dials). A reading set to a fixed unit under **Display → Unit and decimals per reading** (new in 1.8) keeps that unit whatever Data units says; set its **Unit** back to **Auto** to follow Data units again.

## Thresholds (warn/critical) don't fire

Check these first:

1. **Check the threshold unit.** The warn/critical fields compare the **live** reading in the unit the face shows. Limits typed in 1.8 or later keep the unit they were typed in, so ticking **°F** converts them (`80` typed in °C fires at 176 °F). Limits saved by 1.7.1 or earlier and not edited since compare in the unit the face shows: with **°F** ticked, type them again in °F (`176`, not `80`). For byte and rate readings, use HWiNFO's original number and unit before **Data units** changes the display scale: `12000000 B/s` compares as `12000000` even when the key shows `96.0 Mbps`. See [Thresholds & alerts](thresholds-alerts.md#how-the-comparison-works).
2. **Wrong direction.** By default the key alerts when the value goes **at or above** the threshold. For things where *low* is bad (fan RPM, free disk space, remaining battery), tick **Alerts → Alert when the value drops to or below these numbers**.
3. **A dial rotated to a different unit.** Warn/critical values are anchored to the unit they were typed against, so `80` typed while a °C reading was on screen stands down on the 3000 RPM fan you rotate to; the manual **Bar from** / **Bar to** stand down with it and the bar falls back to the session low/high. Edit the threshold while the reading you want is on screen and it re-anchors to that reading's unit. Thresholds saved before this behavior existed keep their old apply-everywhere reach until you next edit one. See [Dial controls & presets](controls.md#thresholds-and-mixed-units).
4. **A key that now shows another kind of reading.** Since 1.9, limits typed in 1.8 or later are off while the key's reading has another unit, such as a fan in place of a temperature. The settings say so under **Warn at**; type the limits again there.
5. **Another reading on the same key.** With two to four readings on a key, **Warn at** and **Critical at** are the first reading's. Each other reading has [its own row](thresholds-alerts.md#limits-for-each-reading-on-a-key) under them.
6. **A wait is set, or the dial is in a strip.** The **Alert after** choice under **Alerts → Timing** holds an alert back for up to 30 seconds. A dial in a [strip](strip-display.md) shows the strip's alert bands, not its own limits.

Other notes:
- Alerts always track the **live** value, even while the key is showing MIN/MAX/AVG (a key press cycles the *displayed* stat, not what's tested).
- On **dials**, in the **One reading** view the number and the range bar's fill take the alert color, and with **Warn at** or **Critical at** set the bar's track marks those zones in muted amber and red whatever the value is doing. The **two-row and three-row overviews** have no bar, so an alerting row shows its **value** in the alert color. Either way the rest of the touchscreen stays themed. On **Ember**, on the **Clear** background, and where a color you chose for the numbers sits close to amber or red, the face or the row is filled like a key's alert face instead. On **keys**, the whole key flips (amber field at warn, red field at critical).
- Leave a field blank to disable that level. Both accept a locale decimal comma (`70,5`).

## A press set to open details shows the alert triangle

The yellow Stream Deck alert cue on a drill-down press means entry was refused, on purpose. In order of likelihood:

- **This deck type has no bundled detail view** (Mobile, Studio, Galleon, pedals, G-keys, or a Virtual Stream Deck smaller than 3x2). The key's settings panel says so under Press. Check [Hardware compatibility](hardware.md) for the other actions supported on that model.
- **HWiNFO is not publishing data** and the detail list is set to *Every reading from this reading's sensor* or *Readings matching a filter*: with no snapshot there is nothing to resolve or match. Fix the data (see the status screens above) and press again. Only *A custom list* opens while HWiNFO is down.
- **The selected sensor is missing** from HWiNFO's current output and the list is *Every reading from this reading's sensor*, so its source cannot be identified. Open the settings and press **Show this instead** where it is offered, or pick another reading.
- **The filter pattern is empty** (*Readings matching a filter*), or holds only `|` and spaces: there is nothing to list until you type a pattern. The panel shows a live match count under the field, so you can see what a pattern gathers before pressing the key.

If instead nothing at all happens on the first press: the Stream Deck app shows an install prompt for the deck's detail profile the first time, and until it is accepted the deck stays put. The plugin drops the attempt after 30 seconds, without a message; accepting later than that returns you to where you were, and the next press opens the view directly (the profile is installed now, so there is no second prompt).

On an **HWiNFO Control** key the alert cue means the command reached nothing: no dial has its **Link ID**, or the dial is in a strip, which only the **Strip** commands reach. See [The HWiNFO Control key action](controls.md#the-hwinfo-control-key-action).

## The detail view says "No detail / selected"

The detail profile is visible but the plugin was restarted underneath it (plugin update, crash recovery), so it no longer knows which sensor opened the view. Press the Back tile (top left) to return to your profile, then open details again. Back always works there, even in this state.

## Dial gestures do nothing

1. **You're on a plain Stream Deck, not a Stream Deck + or + XL.** The **Sensor Dial** action needs a Stream Deck + or Stream Deck + XL encoder (dial + touchscreen). Regular keys use the **Sensor Reading** action instead.
2. **No sensor picked yet**: a fresh dial shows **Pick a sensor** / **rotate to pick**. Turn the dial to select a reading, or pick one under **On the dial now** in the settings panel.
3. **Turns specifically do nothing**: check whether **Ignore turns** is on, whether the dial is **pinned** (it shows "pinned" where it normally says "session"; unpin with the gesture or an HWiNFO Control key), whether its reading is missing (**Sensor missing / waiting** holds the saved pick until the sensor returns), and on Custom whether **Turn** is set to **Do nothing**. The line under **On the dial now** in the settings panel names what changes the reading on this dial, and the list under **Gestures** (Controls) says what each gesture does now.
4. **The dial is in a strip.** There it controls the graph, and its own gestures wait. See [Controls in a strip](strip-display.md#controls-in-a-strip).

Dial gesture reference (Legacy preset, the default): a **turn** cycles your rotation set if you built one, otherwise the readings of the same sensor source · **push** resets session min/max/avg · **touch** cycles current/min/max/avg · **long touch** returns to the live value. The Elite and Custom presets remap these; see [Dial controls & presets](controls.md).

## High memory, high CPU, or a stuck process

The plugin runs one poller regardless of how many keys are visible, and stops polling when no Sensor Reading key or Sensor Dial is on screen (the log then says `Stopped (no visible actions)`).

1. **Perceived high CPU.** Read less often: **Advanced → Connection → Read every** (default 1 second; options 250 ms–5 s). Reading faster than HWiNFO's own update cycle (~2 s by default) re-reads the same numbers. On the Gadget source, tick only the readings you put on the deck: the scan cost grows with the ticked list (see [Data sources](data-sources.md#enabling-gadget-reporting)).
2. **Process lingering after Stream Deck quits.** The plugin watches its parent and exits when Stream Deck dies. If you find an orphaned `plugin.js`/Node process, you can end it in Task Manager; Stream Deck starts the plugin again on its next launch. If it recurs, capture the log (below) and file an issue.
3. **Memory climbing.** [PERF.md](https://github.com/slawrensen/hwinfo-streamdeck/blob/main/PERF.md) records the plugin's memory over the external soaks (`scripts/soak-monitor.mjs`) I run before releases. If you observe growth, note how many keys/dials are live and attach the log.

---

## Reading the plugin log

Stream Deck writes this plugin's log to its own folder:

```
com.lawrensen.hwinfo.sdPlugin/logs/
```

On a normal install that folder lives under your Stream Deck plugins directory, typically:

```
%APPDATA%\Elgato\StreamDeck\Plugins\com.lawrensen.hwinfo.sdPlugin\logs\
```

Files rotate as `com.lawrensen.hwinfo.0.log` (newest) through `.9.log`. Each line is `TIMESTAMP LEVEL Scope: message`, for example:

```
2026-07-05T19:22:50.649Z INFO  HwinfoPoller: Started (1000 ms interval)
2026-07-05T19:22:50.650Z INFO  HwinfoPoller: Opened HWiNFO data source: gadget
2026-07-05T19:29:12.294Z INFO  HwinfoPoller: Stopped (no visible actions)
```

Useful lines to look for:

- `Opened HWiNFO data source: shared-memory` / `gadget`: which interface is actually in use.
- A `Shared memory returned` line: Auto was on the Gadget registry and switched back to Shared Memory (it checks about every 15 seconds while on Gadget).
- `HWiNFO unavailable [<reason>]: …` names the exact failure reason (`not-running`, `disabled`, `busy`, `access-denied`, `gadget-empty`, `bridge-failed`, `invalid`, `unsupported-platform`).
- `Data source layout changed; reopened in place (shared-memory)`: HWiNFO's sensor list grew or shrank (starting a game that adds GPU readings does it) and the poller reopened at the new size and re-read within the same tick, so the values never left the keys. Logged at INFO; it is not an error.
- `Holding last values while the data source reopens [<reason>]: …`: a transient open failure (`invalid`, `not-running` or `busy`). The last values stay on the keys for up to 15 seconds after the last fresh reading, then a status screen appears.
- `Gadget slot <n> withheld: formatted value "…" does not agree with raw value "…"`: one Gadget row was withheld because its two registry fields contradict each other; the other rows keep working. Logged once per reading and slot while the plugin runs; a return to the Gadget source after time on Shared Memory can log it once more.
- `Gadget slots <a> and <b> withheld while they report one name (…)`: two ticked Gadget readings share a source name and label, and both are withheld while they do; the other rows keep working. Logged once while the name stays shared, and again only if it was free for two polls and is shared anew; a return to the Gadget source after time on Shared Memory can log it once more.
- `Page order: …`: which of two pages the Stream Deck app reported first when you switched between them. Each of the two lines appears at most once while the plugin runs.
- `Deck theme = … (source: …)`: the resolved shared theme (the log keeps its older wording).
- `Stopped (no visible actions)`: the poller correctly idled (no leak).
- `Parent probe failed [<code>]`: the plugin could not inspect the Stream Deck app's process. It keeps running; the code names why (`EPERM` means the app is there but sealed off, anything else is unusual).
- `Parent watchdog disabled` / `watchdog standing down`: the app-liveness check found it cannot answer reliably on this machine and switched itself off, which is the safe direction.
- `Parent process gone, and the app did not answer: exiting.`: the app was absent by both the process check and a direct question, so the plugin exited rather than poll for nobody. Seeing this while the app is plainly running is a bug worth reporting.

> **Note:** The log is local-only: the plugin has **no telemetry** and never uploads anything. You choose what to share. It holds the names you gave your decks and the names of withheld Gadget readings, so read it through before you post it. If another program holds the log file, or it is read-only, the plugin keeps running and skips the lines it cannot write.

**Need more detail?** Set the user environment variable `HWINFO_LOG_LEVEL=debug` and restart the Stream Deck app; the plugin then logs where every key and dial appeared (device and position). Levels are `trace`, `debug`, `info` (the default), `warn` and `error`. `trace` needs a debug launch of the plugin; on a normal Stream Deck launch it falls back to `debug` and the log says so. The log also names each connected deck's model and key grid, so it shows exactly what hardware was involved.

---

## Before you file an issue

Run through this first; most problems resolve here:

- **HWiNFO is running** and its **Sensors window is open**.
- At least one interface is enabled: **Shared Memory Support** *or* **Gadget reporting** ("Report value in Gadget" on the sensors you need).
- **Data source** (**Advanced → Connection**) is **Auto** unless you have a specific reason otherwise.
- **Stream Deck 6.9+**, **64-bit Windows 10+**.
- You pressed **Show this instead** or picked the sensor again if it went missing after a hardware or driver change.
- Threshold values use the **displayed temperature unit**, or HWiNFO's **original byte/rate unit** before Data units changes the display scale, and **Alert when the value drops to or below these numbers** is ticked where low is bad.

If it still fails, open an issue at the [project repository](https://github.com/slawrensen/hwinfo-streamdeck) and include:

1. **What you see**: the exact status-screen text (e.g. "Access denied / open settings") or a photo of the key/dial.
2. **HWiNFO version and edition** (free or Pro), and which interface(s) you enabled.
3. **Installed plugin version** (from **Copy support report** or the installed `manifest.json`, not the current Marketplace listing).
4. **Stream Deck software version** and device model (regular, Stream Deck +, Stream Deck + XL).
5. **Windows version**.
6. **The relevant lines from the log** (`com.lawrensen.hwinfo.0.log`), especially any `HWiNFO unavailable […]` and the `Opened HWiNFO data source` lines.
7. **The support report**: the Sensor Reading and Sensor Dial panels have a **Copy support report** button under **Advanced → Support**, and the HWiNFO Control panel has one under **Advanced**. It copies a local JSON summary (plugin and app version, devices by model and hashed ID, data-source state, action states; no sensor values, no sensor names, nothing uploaded). Paste it into the issue.
8. **Whether either HWiNFO or Stream Deck is running elevated.**
