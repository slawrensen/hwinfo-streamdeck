---
title: Get started
nav_order: 3
description: Put your first HWiNFO reading on a Stream Deck key in five steps.
---

Put one live reading on a key, then customize it.

**You need:** Windows 10 or later **x64**, Stream Deck software **6.9+**, and [HWiNFO](https://www.hwinfo.com/download/) running on the same PC. The plugin reads no hardware itself: HWiNFO reads the sensors and shares them, and the plugin shows what HWiNFO shares. Check [hardware compatibility](hardware.md) for your deck.

## 1. Install the plugin

Download [version 1.9.0](https://github.com/slawrensen/hwinfo-streamdeck/releases/download/v1.9.0/com.lawrensen.hwinfo.streamDeckPlugin), open `com.lawrensen.hwinfo.streamDeckPlugin`, and confirm the installation in Stream Deck. The actions list gains an **HWiNFO Sensors** category. [Installation and verification](installation.md#install-the-plugin) covers both GitHub and Marketplace packages.

## 2. Enable sharing in HWiNFO

Start HWiNFO in **Sensors-only** mode. Open **Settings**, enable **Shared Memory Support**, and leave HWiNFO running.

**Free HWiNFO stops Shared Memory after 12 hours.** Re-enable it or restart HWiNFO to resume. Pro removes the limit. HWiNFO's [license page](https://www.hwinfo.com/licenses/) lists this 12-hour limit for Shared Memory Support. [Gadget reporting](installation.md#free-path-gadget-reporting) is the other source; it lacks HWiNFO history and a producer timestamp. Saved readings need [explicit links](data-sources.md#link-readings-across-providers) to follow a change between sources.

<a id="2-drag-sensor-reading-onto-a-key"></a>
## 3. Add Sensor Reading

In Stream Deck, drag **HWiNFO Sensors → Sensor Reading** onto a free display key. Select the key to open its settings. With a readable source, the key shows **Pick a sensor / in settings**. If it shows **Start HWiNFO / check sharing** instead, its settings name the two steps to take in HWiNFO and go on by themselves when readings arrive.

<a id="3-pick-a-reading"></a>
## 4. Select a reading

Until the key has a reading, its settings list up to eight of this PC's readings under **Press a reading for this key**, such as the CPU's temperature, the GPU's usage and the pump, each with its value. Press one and the key shows it.

<figure class="settings-detail">
  <a class="image-link" data-image-viewer href="{{ '/assets/img/setup-card-1.9.png' | relative_url }}" aria-label="Enlarge the settings of an empty key"><img src="{{ '/assets/img/setup-card-1.9.png' | relative_url }}" width="800" height="792" loading="lazy" decoding="async" alt="The settings of an empty Sensor Reading key. Under the header, a card starts with the button &quot;Fill 8 empty keys on this page&quot;. Below it, &quot;Press a reading for this key&quot; lists eight readings with their live values: CPU temperature, usage and power, RAM usage, GPU temperature, usage and power, and a pump. The last line is the link &quot;Search all readings&quot;."></a>
  <figcaption>The settings of an empty key.</figcaption>
</figure>

To set several keys at once, first drag **Sensor Reading** onto each key you want filled: Fill adds no keys. With two or more of them still empty, **Fill 8 empty keys on this page** stands above the list and sets one reading on each, up to eight; the button says how many. For up to ten minutes, **Undo** takes them off again. [An empty key](sensor-reading.md#an-empty-key) says which keys Fill leaves alone.

For any other reading, press **Search all readings**, type part of its name or everyday words such as `cpu temp` or `case fan`, and choose a result. Arrow keys browse and Enter selects.

## 5. Confirm a value

The key should show a number and unit. With fresh Shared Memory data, the settings header shows **Live · Shared Memory**. Compare the selected reading with HWiNFO. Updates follow HWiNFO's own refresh rate.

If you see **Start HWiNFO**, **Shared Memory off**, **Age unknown**, or **Sensor missing**, use the exact message in [Troubleshooting](troubleshooting.md). Gadget can show **Age unknown** until an observed value change establishes freshness; a steady value does not prove it stopped.

<a id="4-find-the-rest-of-the-settings"></a>
## Where to go next

- [Sensor Reading](sensor-reading.md): layouts, graphs, labels and key presses.
- [Sensor details](sensor-details.md): one key can open a page of its sensor's readings. Set **A press** to **Opens sensor details**.
- [Sensor Dial](sensor-dial.md): touchscreen readings, rotation and transparent backgrounds.
- [Strip display](strip-display.md): Sensor Dials joined into one graph across the touch strip.
- [Themes & colors](themes.md): one look for a key or the whole deck.
- [Troubleshooting](troubleshooting.md): find a status message and its next step.
