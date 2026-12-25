---
title: Sensor details
nav_order: 4.5
description: Open related readings from a key and customize the detail view.
---

Press a Sensor Reading key to open related readings on a detail page. The opener stays live as a Back tile.

**Set it up:** open the key's **Press** section, choose **A press → Opens sensor details**, then choose a **Details list**. Stream Deck asks to install the bundled detail profile on first use.

## What it is (and is not)

The detail view is a **plugin-managed profile**, not a native Stream Deck folder. The Stream Deck SDK does not let a plugin place keys inside a user's folders or profiles, so the plugin ships one editable, one-page profile per supported deck type ("HWiNFO Details" in the app's profile list) and switches to it on demand. Pressing Back asks the Stream Deck app to return to the profile you came from.

Practical consequences:

- The first time you open details on a deck, the Stream Deck app asks to install that deck's detail profile. Accept once; later entries switch silently.
- The page is a normal, editable profile, but it ships with every cell already filled: reading tiles, the Back tile, the title and the pagers. Adding a key of your own means replacing one of those, not filling a gap. The plugin never repairs or overwrites what you change. The shipped page holds no data of yours: every tile asks the plugin what to show at runtime.
- What you change on that page is shared. There is one detail page per deck type, so a key you add, or a tile you replace, appears on every drill-down you open on that deck no matter which key you pressed. What still follows the key you pressed is the live content: the reading tiles, the title, the pager range and, until you pick a sensor for it, the Back tile's face. Two settings give each key its own layout on that shared page: **Page layout** keeps chosen cells empty for one key's drill-down, and a Sensor Reading key you placed on the page can be limited to the drill-downs of some sensors. Both are described under [Each key's own layout](#each-keys-own-layout).
- To get the shipped page back, delete the profile under Preferences, Profiles in the Stream Deck app, then open a drill-down again and accept the install. There is no reset inside the plugin, because a plugin cannot edit or repair a profile you already have installed.
- If what you want is a page you lay out yourself, with your own multi-reading keys on it, make a Stream Deck folder instead: right-click a key in the Stream Deck app and choose Create Folder. That is the app's own feature, not this plugin's, and unlike the detail page it belongs to that one key. The trade is that a folder's opener key shows a static icon, while a drill-down key shows a live reading.
- The Stream Deck app never updates a profile that is already installed. When a plugin update changes the page itself, it ships as a new profile revision under a new internal identity, the next drill-down asks once to install it, and the previously installed copy stays untouched in your profile list. Upgrading from a preview works that way, but the release name is "HWiNFO Details" again: remove the preview's detail profiles first, or the new one installs alongside them as "HWiNFO Details copy".
- Back returns you to the profile you came from. After a full Stream Deck app restart the app's own notion of "previous profile" resets, so where Back lands then (or whether it moves at all) is the app's restore behavior, not stored state in this plugin; if it does nothing, switch profiles from the Stream Deck app once and re-enter.

## Turning it on

Open **Press** in the Sensor Reading settings:

| Setting | Choose |
| --- | --- |
| **A press** | **Opens sensor details**, or **Tap cycles; hold opens details** for a half-second hold. **Cycles current, min, max, avg** remains the default. |
| **Readings per tile** | One, two, three or four. The last tile uses however many readings remain. A press cycles the tile's readings together. |
| **Title tile text** | A name for the page, or leave it blank for the sensor name, filter pattern or **Custom set**. |
| **Also go back from this key's own position** | Keeps a second Back tile at the opener's position. On by default. |
| **Details list** | All other readings from this sensor, a custom list, or readings matching a filter. See [Choosing the list](#choosing-the-list). |
| **Page layout** | A fold under the list that keeps chosen cells of the detail page empty for this key's drill-down, page by page. See [Each key's own layout](#each-keys-own-layout). |

Custom lists can mix tile sizes, labels and colors. Use [Editing custom tiles](#editing-custom-tiles) for grouping and drag behavior. Sensor and filter lists update with HWiNFO and cannot pin fixed tile groups.

<a class="image-link" data-image-viewer href="{{ '/assets/img/detail-press-panel.png' | relative_url }}" aria-label="Enlarge image"><img src="{{ '/assets/img/detail-press-panel.png' | relative_url }}" width="800" height="660" loading="lazy" decoding="async" alt="The Press section with A press set to Opens sensor details and the note about installing the bundled detail view, then Readings per tile at One beside an empty Title tile text field, Also go back from this key&#x27;s own position ticked, Details list set to Every reading from this reading&#x27;s sensor, the folded Page layout group and the How the detail view works link."></a>

### Choosing the list

**Every reading from this reading's sensor** lists that sensor's other published readings in HWiNFO's order. The opener's reading appears on Back and is excluded from the list and its count.

**A custom list** uses the readings and order you choose. It also supports individual tile sizes, labels and colors. The list shows one tile per measurement: two saved keys that resolve to the same reading through a confirmed source link or a legacy Gadget alias share one tile, and a key that resolves to the opener's own reading is left to the Back tile.

Since 1.7.1, when a confirmed link or a new **Reading** pick makes a listed key the opener's own reading:

- Its cell stays in your tile layout, hidden. Its tile shows one reading fewer, and every other reading keeps its label, stored color and tile. A four-reading tile that holds it shows as a three-reading tile, without per-reading colors, until you remove the link or pick the earlier **Reading**.
- Editing the list or a tile saves the layout you see. If a reading after the hidden one is in your tile groups, the hidden reading moves to the front of the list in a tile of its own that keeps its label and stored color. Otherwise it keeps its place and its cell while your tile groups have room, so undoing the link or the pick shows it where it was.
- A size you pick for the tile that holds the hidden cell, or for a tile you grow over its place, counts the readings you see. Once the reading is back, that tile is one cell larger than the size you picked.

A tile layout last saved by 1.7.0 keeps the 1.7.0 rule until you next edit the list or a tile, so after such a link or pick its labels and colors can sit one reading off. To move it to the new rule, undo the link or the pick, make any edit while the labels sit right, then link or pick again. That edit stores the tile sizes 1.7.0 would store: a hidden reading that keeps its place takes the cell 1.7.0 gives it, so its tile shows one reading fewer until you undo the link or the pick, and if the edit grows that tile, the next size you pick grows it. When two keys for the opener's reading sit after the last reading your tiles show, an edit made while both are hidden keeps the 1.7.0 rule; the next edit made while one of them shows moves the layout. If you go back to 1.7.0 and edit a list that 1.7.1 saved, then update again, the layout can read one reading off while such a link or pick stands: undo it, make any edit, and link or pick again.

**Readings matching a filter** matches the combined sensor name and reading label across every sensor the current data source publishes. Matches update each poll, and `|` combines patterns: `4090 | pump` lists the card plus the pump. The panel shows a match count, and the pattern becomes the title unless you set one. See [Filter patterns](#filter-patterns) for examples.

### Editing custom tiles

The custom-list editor lets you mix tile sizes and formatting:

- Click a tile's size to cycle through one to four readings. Set cell labels and quad colors; on a full quad tile, the **Abc** button switches to color-coded bare values (it then reads **123**) and back. Ungrouped readings use **Readings per tile**.
- The arrows and drags within a tile reorder readings through the existing tile pattern. Dragging a reading to another tile shrinks the source tile and grows the destination. The blue caret marks the insertion point. A full four-reading tile cannot accept another cell; the reading becomes its own tile beside it.
- Labels and colors move with the reading, including default quad colors. Automatic colors keep adjusting for the theme; moving a reading does not turn them into a chosen color. Other readings keep their colors. If two readings end up with the same color, change one using its color control.
- Removing a reading shrinks its tile without pulling a reading from the next tile. Use the tile's plus to add another. Resizing or shrinking a tile created by **Readings per tile** saves it as an explicit group.

Sensor and filter lists update with HWiNFO and do not support these fixed tile groups.

<a class="image-link" data-image-viewer href="{{ '/assets/img/detail-custom-tiles-panel.png' | relative_url }}" aria-label="Enlarge image"><img src="{{ '/assets/img/detail-custom-tiles-panel.png' | relative_url }}" width="800" height="810" loading="lazy" decoding="async" alt="The custom-list editor under Add readings and its search: three tiles holding two, four and one readings, each with a drag handle and its size (×2, ×4, ×1), the quad with its Abc labels toggle and a color well per reading, up and down arrows and a remove on every reading, a plus on tiles with room and a dashed plus for a new tile, then the note 7 readings across 3 tiles."></a>

Keys without a saved **A press** choice continue to cycle statistics.

## The detail page

<a class="image-link" data-image-viewer href="{{ '/assets/img/detail-view.png' | relative_url }}" aria-label="Enlarge image"><img src="{{ '/assets/img/detail-view.png' | relative_url }}" width="1164" height="704" loading="lazy" decoding="async" alt="A 15-key detail page rendered by the plugin from live HWiNFO data, with Also go back from this key&#x27;s own position unticked by hand so the page holds one Back only: the CPU temperature opener as the top-left Back tile with a small return arrow in its lower-left corner, a title tile reading CPU number 0 and the processor name cut to AMD Ryzen with an ellipsis, over the range 1-11 of 71, a dimmed Previous chevron, a bright Next chevron, and eleven live CPU temperature tiles, one of them badged MAX."></a>

Every detail page has these controls:

- **Back** (always top left, where the native folder back key lives): a real Sensor Reading key whose press is fixed to leaving the view; a small return arrow in the tile's lower-left corner marks it. Fresh from install it shows the sensor you drilled down from, live, with that key's theme, text, units, decimals and thresholds. It stays pressable when HWiNFO is down, when the sensor is missing, and even right after a plugin restart.
- **A second Back under your finger, on by default.** When the opener key's cell maps onto a reading cell of the page, that cell becomes a second Back tile showing the same opener face with the return arrow: tap in, tap out, without moving your hand. The readings flow around it (none are hidden). Untick **Also go back from this key's own position** (called *Repeat Back under this key's own cell* before 1.7) on the opener to keep one movable Back only, the way the 1.5.0 releases shipped it after [issue #5](https://github.com/slawrensen/hwinfo-streamdeck/issues/5) testing; from 1.6.0 the same-finger exit is the default again, and the top-left Back always works regardless.
- **Title** (all decks except the Mini): the sensor name, the filter pattern or your **Title tile text** over the visible range, like `CPU Enhanced` over `1-11 / 46`.
- **Previous / Next**: page through long lists. The chevron dims at either end. Paging happens inside the one profile page; nothing stacks.
- **Reading tiles**: live readings, themed like the opener. At the default one reading per tile, each tile carries the type accent of its own reading; a denser tile (**Readings per tile**) carries its first reading's accent, the same rule the regular stacked, row and quad layouts follow for their first sensor. Pressing a tile cycles current / min / max / avg for everything on it, for this visit; leaving the view resets those. Reading tiles do not inherit the opener's thresholds, because an 80 °C warn level means nothing on a wattage or clock tile. The Back tile keeps its own.
- **No sparklines on reading tiles, by design.** A sparkline needs a history buffer that fills over a minute or more, and a detail page shows dozens of arbitrary readings (up to 128 on a + XL at four per tile) that change with every page turn and every filter, so the lines would draw mostly empty while costing buffer churn on every visit. Your opener key keeps its own sparkline back on your page. Since 1.7, Gadget provides current values only; a detail tile set to MIN, MAX or AVG shows **N/A** with an empty value.

<a class="image-link" data-image-viewer href="{{ '/assets/img/detail-second-back.png' | relative_url }}" aria-label="Enlarge image"><img src="{{ '/assets/img/detail-second-back.png' | relative_url }}" width="1164" height="704" loading="lazy" decoding="async" alt="The same 15-key detail page at the default, with the second Back on: the CPU temperature opener appears twice with the return arrow in its corner, once on the top-left Back tile and once on the center cell where the key sits, the title range reads 1-10 of 71 instead of 1-11, and the readings flow around the second tile."></a>

With **Readings per tile** at four the same page carries 40 readings: ten quad tiles around the two Back tiles, each cell with a short label, the title counting readings rather than tiles, and one tile showing the MAX badge after a press.

<a class="image-link" data-image-viewer href="{{ '/assets/img/detail-dense-view.png' | relative_url }}" aria-label="Enlarge image"><img src="{{ '/assets/img/detail-dense-view.png' | relative_url }}" width="1164" height="704" loading="lazy" decoding="async" alt="The same 15-key detail page with Readings per tile set to four: the CPU temperature opener on the top-left Back tile and again on the center cell as the second Back, the title reading CPU number 0 and AMD Ryzen cut with an ellipsis, over the range 1-40 of 71, and ten quad tiles each carrying four live CPU readings with short per-cell labels such as CPU, CORE, L3 and VDDC, one of them badged MAX."></a>

A hand-grouped custom list mixes sizes on one page: here a single, a stacked pair with its own cell labels, a three-row tile, a quad with chosen cell colors, a bare-values quad, and the rest of the list flowing on at two per tile.

<a class="image-link" data-image-viewer href="{{ '/assets/img/detail-mixed-view.png' | relative_url }}" aria-label="Enlarge image"><img src="{{ '/assets/img/detail-mixed-view.png' | relative_url }}" width="1164" height="704" loading="lazy" decoding="async" alt="A 15-key detail page for a hand-grouped custom list titled Mixed bench over the range 1-24 of 24: a single CPU package power tile, a stacked pair labelled Load and GPU with a MAX badge, a three-row tile of GPU memory junction, CPU fan and pump readings with their labels cut short beside the values, a quad with blue, red, green and yellow cell labels, a bare-values quad showing four color-coded temperatures without labels, five two-reading tiles of CCD core temperatures, and the CPU temperature opener on the top-left Back tile and again on the center cell."></a>

If HWiNFO stops publishing while the view is open, the tiles show the same status screens as ordinary keys and recover on their own; Back keeps working throughout. If a listed reading disappears (custom mode), its place shows **Sensor missing**, or your own label for it, with a dash for the value, and the others do not shift. On a four-reading tile its cell shows the dash, and your label if it has one. Since 1.9, a detail page that was open when its deck went to sleep or was unplugged is as you left it when the deck comes back.

## Each key's own layout

The detail page is one shared page per deck type, so on its own it cannot look different for the CPU key and the GPU key. Two settings change that without a second profile.

### Empty cells: Page layout

Open **Press**, then the **Page layout** fold under the list. It draws the detail page the way this kind of deck lays it out for this key, from live HWiNFO data, one page at a time; **Previous** and **Next** step through the pages.

- Press a reading cell to keep it empty on that page. The tiles move on to the next free cell, so no reading is hidden: the page holds one tile fewer, and the readings that tile would have carried (one, or more with **Readings per tile** above one or a grouped tile) move on to the following pages. Press the cell again to let a reading back in.
- Each page has its own empty cells, up to page 16. Pages past the ones you set fill every cell as before. The fold counts every page the list fills, and **Next** stops at page 16.
- The layout is kept per kind of deck. Empty cells set on a Stream Deck XL do not apply to a 15-key deck, and a Virtual Stream Deck resized into another layout (see [Supported decks](#supported-decks)) shows the plain order until you set cells for that layout too.
- It works with every **Details list** choice, because it is about positions on the page, not about which readings are listed. Tile groups, labels and colors of a custom list are untouched.
- The navigation cells and this key's own cell while the second Back is on cannot be emptied, and the last cell left for readings on a page stays one. If a page's empty cells and the second Back leave no cell for readings, for example after you tick **Also go back from this key's own position** again, the deck ignores that page's empty cells and the fold says so.
- On the deck an empty cell always draws the page's blank tile, also while HWiNFO is down and the other cells show the status screen, and pressing it does nothing.
- If you replaced the tile at that position with a key of your own, there is nothing left to keep empty there and the readings flow as they did.
- Each press saves this one setting once. Opening the fold, paging through it and folding it away save nothing. Version 1.7.1 and earlier ignore the setting and show the plain order.

### Keys you place on the detail page

A Sensor Reading key you put on the detail page shows on every drill-down on that deck. To keep it on the drill-downs of one sensor:

1. Open the drill-down from a key whose reading belongs to that sensor.
2. Select the key you placed. At the top of its settings panel, press **Show only on** *sensor name* **detail pages**.

On a drill-down opened from any other sensor's key, that key then shows a blank tile and a press does nothing. To add another sensor, open its drill-down, select the key and press **Also show on** *sensor name* **detail pages**. The panel lists the sensors the key is limited to, each with **Remove**; removing every one shows the key on all drill-downs again. Off the detail page, for example after you copy it elsewhere, the key works as an ordinary key.

What counts:

- The sensor is the HWiNFO sensor that the drill-down key's own reading belongs to, in every **Details list** mode. A filter drill-down opened from a CPU temperature key counts as a CPU drill-down, whatever the filter lists.
- With Shared Memory the plugin records the sensor by HWiNFO's sensor id, so renaming the sensor in HWiNFO keeps the setting. Gadget publishes no sensor ids, so there it records the sensor name as HWiNFO writes it. A key limited while one data source was in use does not match the same sensor on the other: if the data source changes, press **Also show on** once more on that drill-down.
- If the drill-down key's own reading is missing when the page opens, a limited key stays blank until the reading comes back.
- Only this plugin's Sensor Reading keys can be limited. Keys from other plugins and the Stream Deck app's own actions on the detail page show on every drill-down, because a plugin cannot hide another plugin's key. The Back tile is never limited.

## Configuring the Back tile

The Back tile is an ordinary Sensor Reading key with one fixed job. Select it in the Stream Deck app and its settings panel opens with everything a normal key has: the **Reading** picker, **Label on the key**, **Readings on this key** (one to four readings), the theme strip, **Text color**, **Value shown**, **Decimals**, **°F**, **Graph under the value**, and **Warn at** / **Critical at**. Its header reads *Back tile · sensor detail view*. Two things differ, both stated in the panel:

- Pressing it always returns to the previous profile. A note under the header says so, and the Press section holds only a note in place of **A press** (press settings stored on the tile are kept, unused). The return arrow stays visible on every layout (it sits in a small gap on the divider in the dual, triple and quad layouts).
- Until you pick a sensor, the tile shows the sensor you drilled down from, so a fresh page needs no setup. Once you pick one, the tile shows your pick, and a missing pick shows **Sensor missing** like any key would.

Copying the Back tile elsewhere copies the fixed role with it: a pasted copy still returns to the previous profile when pressed. For an ordinary key, add a fresh Sensor Reading from the actions list instead.

## Filter patterns

The filter is a glob, not a regex: `*` spans anything, `?` matches exactly one character, `|` separates patterns (rule 4), everything else is literal, and case never matters. Every reading is tested against one string: the sensor name, a single space, then the label. For the 4090's first fan that text is `dGPU [#0]: NVIDIA GeForce RTX 4090 GPU Fan1` (the middle of the sensor name is shortened here), which is why one pattern can select by card, by quantity, or across every sensor at once, and why anchored patterns must account for the sensor name at the front. Four rules cover all of it:

1. **Plain text matches anywhere.** A pattern with no wildcard behaves as if wrapped in `*...*`, so `4090` and `*4090*` are the same filter.
2. **One wildcard anchors the whole pattern.** The moment a pattern contains `*` or `?`, the automatic wrapping is off and the pattern must cover the entire combined text. `core*clock` matches nothing, because the text starts with the sensor name, not with "core"; `*core*clock*` is the form you want.
3. **Spaces are literal.** Multi-word plain text works only when the words sit adjacent in the name: `gpu fan` finds the GPU fans, but `core clock` finds nothing because the cores are named `Core 0 Clock`. Span the gap with a star: `*core*clock*`.
4. **`|` adds another pattern.** A filter can hold several patterns separated by `|`, and a reading is listed when any one of them matches. Each pattern follows rules 1 to 3 on its own: `4090|ccd2` lists the whole card plus every CCD2 reading, and in `4090*|ccd2` the star anchors only `4090*`, so `ccd2` still matches anywhere. Spaces around each pattern are trimmed (`4090 | ccd2` is the same filter), while spaces inside one stay literal. The list keeps HWiNFO's order, not the order you typed the patterns in, and a reading two patterns match is listed once. Version 1.7.1 and earlier read `|` as a plain character, so a filter that uses it opens an empty view (`0 / 0`) there.

<a class="image-link" data-image-viewer href="{{ '/assets/img/detail-filter-panel.png' | relative_url }}" aria-label="Enlarge image"><img src="{{ '/assets/img/detail-filter-panel.png' | relative_url }}" width="800" height="876" loading="lazy" decoding="async" alt="Part of the Press section of the settings panel: A press on Opens sensor details, Readings per tile at One, an empty Title tile text field, an unticked Also go back from this key&#x27;s own position, and Details list set to Readings matching a filter; the Filter field holds the pattern star GPU star, a live hint under it reads Matches 94 readings right now, then the help text on how patterns match, the folded Page layout group and the How the detail view works link."></a>

Patterns I ran on my bench in July 2026, when it held an RTX 4090 (512 readings across 21 sensors), with their match counts then:

| Pattern | Matches | What it gathers |
| --- | ---: | --- |
| `4090` | 79 | the whole RTX 4090, selected by its sensor name |
| `gpu fan` | 4 | the card's fan readings (adjacent words, no wildcard needed) |
| `*core*clock*` | 48 | every per-core clock on the CPU |
| `*hot*spot*` | 2 | the CPU IOD hotspot and the GPU hot spot, across sensors |
| `tdie` | 3 | the Tdie temperatures, case-insensitive |
| `*12v*` | 8 | every 12 V rail on the board and the PSU |
| `*temperature*` | 18 | everything HWiNFO literally labels a temperature |
| `?PU*` | 270 | sensors whose name starts with any one character plus "PU" (anchored start) |
| `*` | everything | all readings, paginated |

Combining patterns with `|`:

- `4090 | ccd2`: the whole card plus every reading labelled with CCD2.
- `tdie | *hot*spot*`: the three Tdie temperatures and both hot spots.
- `gpu fan | pump`: the card's fans and the pump.

Two edges worth knowing: an empty pattern refuses entry with the alert cue (there is nothing to list), and a pattern that matches nothing opens an empty view reading `0 / 0`. Two more: leading and trailing spaces are trimmed (spaces only count inside the pattern), and everything past 128 characters is cut. The 128 characters count the whole filter, every `|` and space included, and the cut happens before the filter is split into patterns. Empty patterns are skipped, so a doubled or trailing `|` changes nothing in the list, though the title tile still shows the filter as you typed it unless you set **Title tile text**; a filter made only of `|` and spaces counts as empty. `|` always separates and cannot be escaped; HWiNFO's own sensor names and labels do not contain it, and a name you renamed to include one still matches a `?` in that spot. The panel's live count reflects all of this before you press.

## Supported decks

One bundled profile per deck type. The layouts are generated from one table and validated by tests; reading slots fill left to right, top to bottom around the navigation tiles.

| Deck | Grid | Reading tiles per page |
| --- | --- | --- |
| Stream Deck Mini | 3x2 | 3 (no title tile) |
| Stream Deck (every 15-key revision) | 5x3 | 11 |
| Stream Deck Neo | 4x2 | 4 |
| Stream Deck + | 4x2 keys | 4 (dials stay inert in the view) |
| Stream Deck XL | 8x4 | 28 |
| Stream Deck + XL | 9x4 keys | 32 |
| Virtual Stream Deck | your size | by fit (see below) |

**Readings per tile** multiplies those counts without touching the page: the tiles stay put and each carries up to four readings, so a + XL page lists up to 128 readings at once and the paging steps by readings, not tiles. The second Back (on by default) still costs exactly one tile per page.

The Virtual Stream Deck's canvas is whatever size you gave it, so it borrows a layout instead of owning one: entry picks the richest keypad layout that fits its grid. A 10x10 virtual deck runs the + XL layout (32 tiles per page; its baked dial bank is empty, so the page references no dials), a 5x3 one the 15-key layout, down to the Mini layout at 3x2. Below 3x2 there is no room for Back plus the pagers, and entry refuses with the alert cue.

Mobile (variable canvas, no verified install flow), Studio, Galleon 100 SD, pedals and G-keys have no bundled detail profile. A press configured to open details shows the Stream Deck alert cue instead of switching. The Press section says *Sensor details are not available on this deck*. This does not establish support for the other sensor actions on those devices; see [Hardware compatibility](hardware.md). Displayless devices can use HWiNFO Control.

## Privacy

Nothing changes: no telemetry, no network access. The bundled profiles are static layout files; your sensor choices stay in the key's own settings, which the Stream Deck app already saves and exports with your profiles.
