# Marketing assets

The Elgato Marketplace listing images for HWiNFO Sensors. The boards use
production renderers with sample scenarios, live HWiNFO inputs and generated
histories. They are sample-data renders, not physical screenshots. Their
faces draw in Tahoma, the default Text font, as the device does (before 1.7
the renders drew Segoe UI while the device drew Tahoma).
`shot-2-hardware.png` is the photograph of the plugin on real hardware,
taken in July 2026 on an earlier version, in Tahoma.
Multi-row dials now go through the runtime action composer, including its
formatting, settings and color precedence.

Issue #31 exposed a gallery mismatch: the released script supplied per-row
`palette.accent` directly, while the 1.6.0 action used normal Text colors.
The historical [1.6.0 script and assets](https://github.com/slawrensen/hwinfo-streamdeck/tree/v1.6.0/marketing)
remain in that release; the [original script](https://github.com/slawrensen/hwinfo-streamdeck/blob/v1.6.0/scripts/marketplace-shots.mjs)
records their source. The colored multi-row examples were not achievable
with released settings.

`shot-7-dial-views.png`, `shot-1-hero.png` and `thumbnail.png` use the
default numeric Text styling. Automatic category colors require **Color numbers by sensor type** under
Display, Text color on Theme text or Dimmed, and Accent colors on By sensor
type. 1.7 also has individual **Reading colors**, which also work with
Accent colors on Theme accent everywhere; neither option exists in 1.6.0.
Regenerating assets does not update the Marketplace listing.

`issue-31/before-after.png` compares identical fixtures through the production
composer, changing only the new setting. Both temperatures share pink, fan
uses cyan, power gold and load purple. Labels, units, graphs, selection and
footer keep their ordinary styling. Explicit valid Custom Text overrides
sensor coloring; Dim applies the existing blend with a numeric contrast
floor on the actual row background. Alerts retain priority; accents off,
Paper and unknown categories keep normal text.

| File | Use | Spec |
| --- | --- | --- |
| `app-icon-288.png` | Marketplace app icon | 288x288 |
| `thumbnail.png` | Listing thumbnail | 1920x960 |
| `shot-1-hero.png` | Gallery 1: sample-data deck render | 1920x960 |
| `shot-6-multi.png` | Gallery 2: two, three and four readings on one key | 1920x960 |
| `shot-8-drilldown.png` | Gallery 3: a key opens a page of the whole sensor | 1920x960 |
| `shot-2-hardware.png` | Gallery 4: real Stream Deck + XL photograph board | 1920x960 |
| `shot-4-settings.png` | Gallery 5: the settings panel | 1920x960 |
| `shot-7-dial-views.png` | Gallery 6: production-composed sample dial views | 1920x960 |
| `shot-3-themes.png` | Gallery 7: all seven themes + alert states | 1920x960 |
| `shot-5-dials.png` | Generated, not uploaded: Stream Deck + dials | 1920x960 |
| `shot-9-backgrounds.png` | Dials over touch strip pictures: Stream Deck app captures (1.7.1) | 1920x960 |
| `shot-10-strip.png` | Strip display: Trend, Lanes, Heat and Meters across a whole strip | 1920x960 |
| `shot-11-deck-backgrounds.png` | Stars, Dusk and Nebula, each across a whole Stream Deck + XL (Elgato's device image) | 1920x960 |
| `shot-12-key-backgrounds.png` | Keys on Tint over a page picture (Elgato's device image) | 1920x960 |
| `shot-13-fill.png` | An empty key's settings beside the page one press fills (Elgato's device image) | 1920x960 |
| `hwinfo-streamdeckxlplus.png` | Photo master: Camera Raw develop of the Sony A7 III capture | source |
| `hwinfo-streamdeckxlplus-squared.png` | Photo master as the board consumes it; the board's default source | source |

`scripts/validate-release-copy.mjs` checks every fixed-spec asset above exists
at the dimensions listed, so a missing or wrong-sized asset fails `npm run
release:validate`. The two photo masters are sources, not portal uploads, and
are not size-checked.

## Regenerate

Shots 10, 11 and 12 need no HWiNFO: `npx tsx scripts/docs-v18-images.mjs`
draws them with the 1.8 documentation boards from fixed sample values
(`scripts/lib/boards-18.ts`). Shots 11 and 12 show whole decks, so they
put the plugin's faces on Elgato's own front-facing image of the Stream
Deck + XL ("SD + XL (Product Shot) 01" from the Stream Deck + XL press
kit in the Elgato Media Room): Elgato asks that its hardware be shown
with its official resources. That file is Elgato's and is not in this
repository; put it in `release/official-elgato/press-kit/` or name its
folder in `ELGATO_PRESS_KIT` before running the script. The picture
behind the keys in shot 12 is the Cosmic Cliffs
([NASA, ESA, CSA, and STScI](https://esawebb.org/images/weic2205a/),
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), cropped), from
`docs/assets/img/showcase/pictures/`; each still's footnote carries its
credits.

Shots 1, 3, 5, 6, 7, 8 and the thumbnail render straight from the renderers
with live HWiNFO running. Shot 8 shows the GPU's fans, so render it with the
GPU under load:

```bash
npx tsx scripts/marketplace-shots.mjs marketing
```

The default keeps multi-row sensor coloring off. To generate explicitly
marked preview boards in a separate output directory, append
`--sensor-value-colors`. Generate the reproducible comparison without live
HWiNFO using `npx tsx scripts/dial-color-comparison.mjs`.

Shot 4 composites three real property-inspector screenshots, so it needs a
capture directory. Full pipeline:

```bash
npm run build
node scripts/pi-harness.mjs                 # keep running in its own terminal
node scripts/capture-pi.mjs <dir>           # captures: pi-settings, pi-picker,
                                            # pi-picker-block, pi-key-quad-rows,
                                            # pi-key-detail-filter, the dial set,
                                            # pi-control
npx tsx scripts/marketplace-shots.mjs marketing <dir>
```

Shot 4 uses `pi-picker-block.png`, `pi-key-quad-rows.png` and
`pi-key-detail-filter.png`; the dial/control captures feed the docs site
(`docs/assets/img/`). To rebuild shot 4 alone, append `--only-settings`: it
skips the other boards, though loading the script still needs HWiNFO Shared
Memory with the readings named in `K` (the CPU temperature and pump rows). On a machine without an
RTX 4090, set `PI_CAPTURE_FILTER` (for example `*GPU*`) for the capture's
filter step. The 1.7 shot 4 was built this way on 2026-10-11 from panel
build 1.7.0.0-d28 with the filter `*GPU*`.

Shot 2 wraps the real-hardware photograph in the standard board chrome:

```bash
node scripts/shot2-hardware.mjs             # rebuilds from the squared master
node scripts/shot2-hardware.mjs <photo>     # or from any new export
```

The photo masters are `hwinfo-streamdeckxlplus.png` and
`hwinfo-streamdeckxlplus-squared.png`, which for the current shot hold the
same pixels: the frame was taken square on to the deck, so it needed no
perspective pass, and the "squared" name is kept because the board reads it by
default.

Current master, replacing the earlier iPhone ProRAW capture: Sony A7 III, FE
85mm at f/2.5, 1/400, ISO 1600, developed once in Adobe Camera Raw from an XMP
sidecar. Exposure +0.55 into the 1.07 EV of highlight headroom the frame had
spare, highlights -25 and whites 0, shadows +75 and blacks +12 to bring the
chassis and dials out of black. Nothing clips.

The grade is measured against the renderer rather than judged by eye. The Warn
and Crit demo keys are the only large flat colour patches in the frame and
their values are fixed in themes.json (#E8940D and #CB2114, never themed,
never accented), so they serve as a colour target. The camera first recorded
80% of the renderer's saturation and, once that was corrected, only 68% and
74% of its brightness, because the highlight suppression protecting the
screens was landing on the screens themselves. Relaxing it to -25/0 rather
than raising exposure keeps the chassis dark while the faces land at 93% and
96% of target saturation and 85% and 94% of target brightness, still with
nothing clipped. `colorcheck.py` in the session scratchpad measures this; rerun
it after any regrade. There is no exposure
blending and no compositing: the touch strip sits slightly outside the depth of
field at f/2.5, and it was recovered with a bounded Richardson-Lucy
deconvolution of that region (Gaussian PSF sigma 1.9, 26 iterations, damped so
flat dark areas keep the original pixels) rather than by borrowing a sharper
strip from another frame, because the other frames have a different sensor
configured on the strip and would have shown a deck state that never existed.

The app icon is resized from the plugin's own marketplace icon:

```bash
npm run icons                               # renders imgs/plugin/marketplace(@2x).png
# then: sharp-resize marketplace@2x.png -> app-icon-288.png (288x288)
```

Copy baked into these images follows `docs/release/COPY_RULES.md`: plain
language, no em dashes and claims supported by the product. The validator
cannot read PNG text; inspect the rendered captions after regenerating.

The additional `issue-31/custom-before-after.png` comparison is sample data
through the same production dial composer. Generate it with
`npx tsx scripts/dial-color-comparison.mjs marketing/issue-31 --custom`.
Both sides use Text: Theme, Type accents: OFF, identical readings, histories,
selection and layout. Only `readingColors` changes, using the achievable
Display → Reading colors → Signal preset. CPU and GPU temperatures can
therefore differ while graph lines keep their previous colors. This is preview
evidence, not a physical screenshot or a claim about the stable Marketplace build.

The historical docs image `docs/assets/img/pi-dial-reading-colors-preview.png` is the
maintainer's unedited `multicolor.png` Stream Deck app capture, supplied on
2026-09-09 with preview 1.6.92.0 installed. It shows the individual color
controls for five readings. It is a settings-panel screenshot, not a photo
of the physical display or a replacement for the stable Marketplace assets.

## 1.7 documentation images

These images document 1.7 on the docs site. They are not Marketplace
gallery images:

- `docs/assets/img/dial-reading-colors-1.7.png`: fixed sample data composed by
  the production dial action. Three-row and two-row examples compare
  automatic text with individual colors. Both sides use Void, Text → Theme
  and Type accents off.
- `docs/assets/img/reading-status-1.7.png`: simulated source states rendered
  by the production key and dial code. It shows Source busy, no new Shared
  Memory data and Gadget Age unknown.
- `docs/assets/img/pi-dial-reading-colors-1.7.png`: the 1.7 settings panel
  (its build is in the image's provenance file) captured through the local
  test host with live HWiNFO.

The first two are sample-data renders. None is a photograph of a physical
display. Generate them with `npx tsx scripts/docs-v17-images.mjs`; capture
the panel with `node scripts/capture-pi-reading-colors.mjs`. Provenance
records sit beside the images.
