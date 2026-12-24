---
title: Status screens
nav_order: 9
description: Identify key, dial and settings-panel messages.
---

The first line names the observed state; the second gives a next step, or names the reading that is missing. A key and a dial use the same first line for the same state; only the second line differs where a dial needs another step or fewer letters. Use the tables below to identify the message, then follow [Troubleshooting](troubleshooting.md) for a full repair path. Source errors usually recover when readable data returns; **Bridge failed** can require an installation repair and plugin restart.

## Key screens

<a class="image-link" data-image-viewer href="{{ '/assets/img/reading-status-1.7.png' | relative_url }}" aria-label="Enlarge image"><img src="{{ '/assets/img/reading-status-1.7.png' | relative_url }}" width="1360" height="665" loading="lazy" decoding="async" alt="Key and dial status examples: Source busy and retrying; Not updating with check sharing; Age unknown with check Gadget."></a>

| Key shows | What it means | How to fix it |
| --- | --- | --- |
| **Start HWiNFO** / *check sharing* | HWiNFO isn't running, or isn't sharing with the selected data source (in Auto, through neither Shared Memory nor Gadget). The plugin cannot tell these two apart. | Start HWiNFO in Sensors-only mode with **Shared Memory Support** enabled, or enable **Gadget reporting** and tick the sensors you need. HWiNFO's [license page](https://www.hwinfo.com/licenses/) lists the free version's 12-hour limit for Shared Memory Support. |
| **Source busy** / *retrying* | The sensor source was busy or changed during a read. | The plugin retries automatically on the next poll. |
| **Shared Memory** / *is off* | HWiNFO reports Shared Memory Support as disabled. In Auto, a key saved on Shared Memory also shows this while the plugin reads Gadget. | Re-enable it in HWiNFO **Settings**. On the free version it switches off after 12 hours. Auto can use Gadget when enabled; saved readings need [explicit links](data-sources.md#link-readings-across-providers) to work across sources. |
| **Not updating** / *check sharing* | No new Shared Memory measurement evidence has been observed within the grace period. | Check HWiNFO and Shared Memory Support; a busy connection can also prevent reads. |
| **Age unknown** / *check Gadget* | Unchanged Gadget values may be a steady reading or left by a killed or crashed HWiNFO. | Check HWiNFO and Gadget reporting. |
| **Access denied** / *open settings* | Windows denied access needed to read the sensor source; the error does not identify which access rule failed. | Open settings and choose **Copy support report** (*Advanced → Support*) for support. Review the Windows account, session and privilege settings of HWiNFO and Stream Deck. |
| **Tick sensors** / *in Gadget* | The Gadget registry is present but has no readable sensor rows. | In HWiNFO, open Configure Sensors and the HWiNFO Gadget tab; check Enable reporting to Gadget and tick the readings you need. |
| **Needs x64** / *Windows* | Unsupported platform: HWiNFO's interfaces aren't readable here. | This plugin needs 64-bit (x64) Windows. macOS and Windows-on-ARM are unsupported. |
| **Pick a sensor** / *in settings* | The key works, but no sensor is selected yet. | Open the key's settings and press one of [the readings they list](sensor-reading.md#an-empty-key), or search for another. |
| **Sensor missing** / *pick again* | The saved reading isn't in the current source output. The second line is the key's own label when it has one, else the reading's name when the plugin knows it. | Open the key's settings: they name the reading and can [show another in its place](data-sources.md#replace-a-reading-hwinfo-no-longer-lists) on every page. A provider switch needs an explicit reading link, and a renamed Gadget reading needs reselection. Two ticked Gadget readings that share a source name and label are both withheld while both are ticked: in HWiNFO, untick or relabel the one your key should not show, and the other comes back on its own. |
| **Source error** / *open settings* | The sensor source could not be opened or validated. In Auto mode a Gadget failure shows this only while Shared Memory is not running. | Open settings and choose **Copy support report** (*Advanced → Support*) for support. See [Troubleshooting](troubleshooting.md#keys-show-source-error). |
| **Bridge failed** / *reinstall* | The native HWiNFO bridge (`bin/hwsm.node`) could not load. | Reinstall the plugin from its release package, then restart it. Keep any Windows or security-software report for support. See [A scanner or Smart App Control blocks a file](troubleshooting.md#a-scanner-or-smart-app-control-blocks-a-file). |

> **Note:** *Start HWiNFO*, *Not updating*, and the rest come from the data source (see [Data sources](data-sources.md)). *Pick a sensor* and *Sensor missing* are about this specific key's selection; the data source is fine. *Bridge failed* is about the plugin's own install, not HWiNFO.

## Dial screens (Stream Deck +)

Dials show the same states in the touchscreen's two-slot layout: the key's first line as the title, and a value line shortened to fit. Shared Memory and x64 put the key's two lines on one:

| Dial title | Dial value |
| --- | --- |
| Start HWiNFO | check sharing |
| Source busy | retrying |
| Shared Memory off | enable in HWiNFO *(in Auto also for a reading saved on Shared Memory while the plugin reads Gadget)* |
| Not updating | check sharing *(shared memory)* |
| Age unknown | check Gadget *(gadget)* |
| Access denied | open settings |
| Tick sensors | in Gadget |
| Needs x64 Windows | a lone dash (placeholder glyph, no next step) |
| Source error | open settings |
| Bridge failed | reinstall it *(the native bridge `bin/hwsm.node` didn't load; reinstall the plugin)* |
| Pick a sensor | rotate to pick *(no sensor selected yet; the hint line says "or use the settings panel")* |
| Sensor missing | waiting *(the saved sensor isn't in HWiNFO's output; the hint says "reselect in settings")* |

Like the key screens, the frozen-data message is **source-aware**: a dial reading from the Gadget registry says *check Gadget*, never *check sharing*.

On a dial with **Background** set to **Tint**, **Outline** or **Clear**, these screens show their text without the empty range bar; **Glass** keeps it as a faint groove. See [Transparent background](sensor-dial.md#transparent-background).

While **Sensor missing / waiting** shows, the dial ignores turns so a temporary dropout (an HWiNFO restart, a device asleep) can't bump you off the saved reading; it recovers on its own when the sensor returns. Separately, a live dial can carry a small **"cycle paused"** or **"pinned"** label on its bottom line: those aren't status screens, they're the pause and pin states described on [Dial controls & presets](controls.md#pause-pin-and-reset-reach).

## In the settings panel

A key's or dial's settings panel names the state in its header, using the face's words for a problem: for example **Live · Shared Memory**, **Start HWiNFO**, **Not updating for 42 s**, **Age unknown**, **Sensor missing**, or **Reopening source · key unchanged**. Before the plugin answers it reads **Connecting to the plugin**, and **The plugin is not responding** if no answer comes.

When there is something to fix, a box right under the header says what, with the steps that can help:

| State | What the box offers |
| --- | --- |
| **Start HWiNFO** | The two steps to take in HWiNFO, **Check again**, **All setup steps** |
| **Shared Memory off** or **Tick sensors** | **Check again**, **All setup steps** |
| **Shared Memory off** for a reading saved on Shared Memory, while the plugin reads Gadget | **Link it to a Gadget reading**, **Check again** |
| **Source busy**, **Not updating** or **Age unknown** | **Check again** |
| **Access denied**, **Source error**, **Bridge failed** or **Needs x64 Windows** | **Copy support report**, **Check again** |
| **Sensor missing** | The reading's name. **Show this instead** beside up to two other readings, for [every page](data-sources.md#replace-a-reading-hwinfo-no-longer-lists), and **Pick another for this key only** (or dial, or strip) |
| **Sensor missing** for a Gadget reading, while the plugin reads Shared Memory | **Link it to a Shared Memory reading**, **Pick another for this key only** |
| **Sensor missing** for a calculated reading that was deleted | **Pick another reading**, **Calculated readings** |
| HWiNFO runs but publishes no readings | **All setup steps** |
| **Reopening source** | None. The key or dial stays as it was for up to 15 s after the last new data, then shows live values or the problem. |
| **The plugin is not responding** | None. Settings you change are still saved; restarting the Stream Deck app restarts the plugin. |

With **Data source** set to one provider only, a box about missing data says so and adds **Data source setting**. The header speaks for the first reading of a key or dial. The box can name any reading the key, dial or strip draws: the first missing one, and how many more are missing. A key with no reading yet has a list of readings here instead ([An empty key](sensor-reading.md#an-empty-key)).

**All setup steps** opens **HWiNFO setup steps** under *Advanced → Connection*. **Check again** asks the plugin for a fresh answer. If nothing changed, the message says so with the time of the answer and how often the plugin reads HWiNFO on its own. While HWiNFO data is unavailable, the saved reading and every setting stay saved, and the panel never calls the reading missing. On a healthy Gadget source one line says *Gadget registry: current values only, no min, max or average*, and the full note is under *Advanced → Connection*; when the plugin withholds a Gadget reading, the full note shows under the header instead, because it asks you to act.

## Recovery is automatic

Source errors do not require removing the key. While a reading action is visible, the plugin retries:

- When the source is unavailable, it tries to open it on every poll tick.
- When Shared Memory has no new measurement evidence for about 15 seconds, it checks a fresh connection about every 5 seconds. Gadget uses **Age unknown** because unchanged registry values do not establish whether HWiNFO is still publishing.
- In **Auto** mode on Gadget, it checks for Shared Memory about every 15 seconds and switches back when it can read it. Saved selections still need the appropriate identity or an explicit link.
- A transient read failure can retain the last display within the freshness grace period. A layout change triggers a reopen and another read; the settings panel says **Reopening source** meanwhile, never **Live**. If recovery fails, the source status replaces the reading. *Access denied*, *Shared Memory off* and *Tick sensors* appear without that grace period.

**Bridge failed** remains cached for the plugin process, so after repairing the installation, restart the plugin. A loader error alone does not establish whether a file is damaged, missing or blocked.

> **Related:** the *Shared Memory off*, *Not updating*, and *Tick sensors* screens all trace back to how HWiNFO is publishing; see [Data sources](data-sources.md) for the Shared Memory vs. Gadget trade-offs and the 12-hour free-version timer.
