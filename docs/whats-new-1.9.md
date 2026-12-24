---
title: What's new in 1.9
nav_order: 1.5
description: One press sets an empty key or replaces a missing reading, a dial's number shows its alert, and what an upgrade changes.
---

**1.9.0.0 offers this PC's readings on an empty key, and shows another reading
in place of one HWiNFO no longer lists, one press each.** A dial's alert colors
its number, and a strip's numbers carry their unit. The
[changelog](changelog.md) lists every change.

<a class="image-link" data-image-viewer href="{{ '/assets/img/filled-page-1.9.jpg' | relative_url }}" aria-label="Enlarge image" data-image-credit="Device image: Elgato."><img src="{{ '/assets/img/filled-page-1.9.jpg' | relative_url }}" width="1600" height="1432" decoding="async" alt="A Stream Deck + XL with eight filled keys in two rows of four: CPU temperature, usage and power and memory load, then GPU temperature, usage and power and the pump. The other keys are dark. The touch strip shows one graph with a lane each for the CPU&#x27;s temperature, usage and power."></a>

*The eight readings **Fill 8 empty keys on this page** sets, on a Stream Deck + XL. The strip is from **Build screens**. Device image: Elgato.*

## An empty key

The settings of a key with no reading start with up to eight of this PC's readings and their values: the CPU's temperature, usage and power, RAM usage, the GPU's temperature, usage and power, and the pump or a fan. Press one and the key shows it.

- **Fill 8 empty keys on this page** sets one on each of the page's empty keys, up to eight. **Undo** takes them off again for ten minutes.
- The reading search takes everyday words: `cpu temp`, `ram`, `gpu usage`, `graphics card`, `case fan`.

See [An empty key](sensor-reading.md#an-empty-key).

<a class="image-link" data-image-viewer href="{{ '/assets/img/setup-card-1.9.png' | relative_url }}" aria-label="Enlarge image"><img src="{{ '/assets/img/setup-card-1.9.png' | relative_url }}" width="800" height="750" loading="lazy" decoding="async" alt="The settings of an empty Sensor Reading key. Under the header, a card says &quot;Press a reading for this key&quot; and lists eight readings with their live values: CPU temperature, usage and power, RAM usage, GPU temperature, usage and power, and a pump. Below them are the button &quot;Fill 8 empty keys on this page&quot; and the link &quot;Search all readings&quot;."></a>

*The settings of an empty key.*

## A part that was replaced

After a new graphics card, the keys, dials and strips that showed the old one say **Sensor missing**. Their settings now name the reading and, on Shared Memory, offer up to two others. **Show this instead** shows one of them wherever the old reading was saved, on every page.

Your labels, colors, limits and detail lists stay, and no key, dial or strip is changed. If the old reading comes back, it shows itself again. See [Replace a reading HWiNFO no longer lists](data-sources.md#replace-a-reading-hwinfo-no-longer-lists).

<a class="image-link" data-image-viewer href="{{ '/assets/img/replace-reading-1.9.png' | relative_url }}" aria-label="Enlarge image"><img src="{{ '/assets/img/replace-reading-1.9.png' | relative_url }}" width="800" height="628" loading="lazy" decoding="async" alt="The settings of a key whose GPU Temperature HWiNFO no longer lists. The header says Sensor missing. A card offers the GPU Temperature of the graphics card in this PC with its value and the button &quot;Show this instead&quot;, and under it the link &quot;Pick another for this key only&quot;."></a>

*The settings of a key whose reading HWiNFO no longer lists.*

## Alerts you can see on a dial

In an alert the number on a one-reading dial turns amber or red with the bar. On **Ember**, on the **Clear** background, and where a color you chose for the numbers sits close to amber or red, the face or the row is filled like a key's. See [Thresholds & alerts](thresholds-alerts.md).

<a class="image-link" data-image-viewer href="{{ '/assets/img/dial-alerts-1.9.png' | relative_url }}" aria-label="Enlarge image"><img src="{{ '/assets/img/dial-alerts-1.9.png' | relative_url }}" width="1464" height="530" loading="lazy" decoding="async" alt="One CPU temperature dial at rest, past Warn at and past Critical at. On Void the number and the bar turn amber, then red. On Ember the whole face fills with amber, then red."></a>

*One dial at rest, past **Warn at** and past **Critical at**. On **Ember** the face is filled.*

## Strip numbers with their unit

In a Group's **Tiles** and **Now** views, each memory size and transfer rate carries its own unit. Before, 453 MB beside 14.9 GB read as 453 under **GB**. See [Group](strip-display.md#group).

The gap 1.8 listed is closed where the plugin can tell: a Sensor Dial pasted from a second copy of a strip's profile now asks before its setup replaces the strip's. [Copies and other decks](strip-display.md#copies-and-other-decks) names the cases it cannot tell.

## What changes on your deck

These show after the update without a press.

| What | Before | Now |
| --- | --- | --- |
| No data from HWiNFO | **Start HWiNFO** / not detected | **Start HWiNFO** / check sharing. The plugin cannot tell a closed HWiNFO from one that shares nothing. |
| A key with a missing reading | **Sensor missing** / pick again | The second line is the key's label, or the reading's name when the plugin knows it. |
| A reading saved on Shared Memory, while Auto reads Gadget | **Sensor missing** | **Shared Memory** / is off |
| A one-reading dial in an alert | Only the bar changed color, and at the lowest value of the session it was empty. | The number and the bar take the color, or the face is filled. |
| A two- or three-row dial in an alert, on **Ember**, on **Clear** or with number colors close to amber or red | The number took the color. | The row is filled. |
| A **Bar** or **Ring** key in an alert | The zone of the limit it had passed was lost in the alert color. | The zone stays in sight. |
| A key whose limits were typed in 1.8 and whose reading now has another unit | The limits were compared anyway. | They are off until you type them again. The key's settings say so under **Warn at**. |
| A dial's limits typed in 1.8, when HWiNFO switches between °C and °F | They turned off. | They convert. |
| **Alert after** on a key | Sleep and a closed HWiNFO counted as waiting. | Only time in which the plugin read HWiNFO counts. |
| **Auto** decimals just under a step | 99.97 read 100.0, and 9.996 read 10.00. | 100 and 10.0 |
| **Recent samples** after one missed read | Every graph started again from empty. | The line goes on. |
| HWiNFO set to update less often than every 15 seconds | **Not updating** between two updates | The value stays. |
| Several hundred readings ticked for Gadget | Read once in every **Read every** | Read less often. With 554 ticked and **Read every** on 1 second, every 2 seconds. |
| An open detail page after its deck was away | **No detail selected** until you pressed Back | The page is as you left it. |
| A log file held by a backup or a viewer | The plugin could stop. | It keeps running and skips those lines. |
| A strip's **Tiles** and **Now** with sizes or rates | One unit for all | A unit with each number, and some shorter names in **Tiles**. Where they do not all fit, **Now** numbers only the highest and the highlighted bar. |
| A strip's current value past its limit | It kept its color on **Trend**, **Area**, **Compare**, **Lanes** and **Heat**. | It turns amber or red there too. |
| A strip when HWiNFO stops | Most lines kept their color, and Gadget said **stale**. | Every line fades, and Gadget says **Age unknown**. |
| A strip's reading HWiNFO no longer lists | After a restart it was named by an internal number. | By its last name or its kind |
| A strip graph of every temperature, with HWiNFO in °F | It found no reading. | It takes them in °F. |
| A unit fixed for a reading in a strip's **Group**, when Auto moves a linked reading to the other source | It was lost. | It stays. |

## Upgrading and going back

- 1.9 only adds settings, and reads every 1.8.0 setting as before, apart from limits on a reading in another unit (above).
- Going back to 1.8.0 keeps what 1.9 saved. A key filled by 1.9 is an ordinary key there. A replaced reading says **Sensor missing** until you pick another or come back to 1.9.
- Requirements are unchanged.

The 1.9.0.0 entry of the [changelog](changelog.md) says what has been checked so far, and the [hardware page](hardware.md) lists what ran on which device.

Upgrading from 1.7? [What's new in 1.8](whats-new-1.8.md) and [What changed in 1.7](whats-new-1.7.md) cover the earlier steps.
