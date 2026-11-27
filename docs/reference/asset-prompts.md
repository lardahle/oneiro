# Oneiro — asset generation prompts (for ChatGPT / image gen)

Mood references are in `docs/reference/mood/` (1–6). Attach them for style.

## Aesthetic north star
Greek **Oneiroi** — dark-winged dream-spirits who pass through the **gate of horn**
(true dreams) and the **gate of ivory** (false dreams). Antique engraving / woodcut,
occult book-plate. **Palette: aged parchment `#e8ddc5`, antique gold `#c9a24a`, dark
gray `#14130f` / charcoal black.** No other colors. Fine cross-hatching + stipple
**dithering**, high contrast, slightly ominous and oneiric.

## Hard technical constraints (watch display — include these in every prompt)
- **Transparent background (PNG).**
- **High contrast, dithered/stippled** so it reads at small size on a dim AMOLED.
- **Limited palette only:** parchment, antique gold, charcoal/black. No gradients-as-color.
- Clean silhouette; readable when shrunk to ~120 px.
- Output square, generous resolution (I'll downscale + convert to the watch's TXI format).

---

## Prompt A — corner wings (primary ask: "wings in the corners")
> A single outstretched feathered wing of a dream-spirit, rendered as an antique
> engraving / woodcut with fine cross-hatching and stipple dithering. Aged parchment
> and muted antique-gold feathers with deep charcoal-black shadows — no other colors.
> The wing fans out from a lower inner point to fill a corner, feathers sweeping
> outward. Transparent background, high contrast, limited palette, crisp at small size.
> Mystical, oneiric, faintly ominous — the wing of a Greek Oneiros. Square image.

*(Generate one; I'll mirror/rotate it for all four corners so they match.)*

## Prompt B — central Oneiroi motif (optional, behind the clock)
> A serene but uncanny bearded dream-spirit's face with pale blank eyes, flanked by two
> large outspread feathered wings, as a baroque engraving / old occult book-plate. Aged
> parchment, antique gold and charcoal-black only; fine cross-hatching and dithered
> shading. Symmetric, framing an empty central space (for a clock to sit in).
> Transparent background, high contrast, reads at small size. Greek Oneiroi.

## Prompt C — gate emblems (small accents: horn vs ivory)
> Two tiny ornamental gate emblems side by side — one carved of **horn**, one of
> **ivory** — as minimal engraved woodcut icons. Aged parchment, antique gold, charcoal
> only; dithered, high contrast, transparent background, crisp at ~40 px. Greek myth,
> gates of dreams.

## Prompt D — reality-check overlay frame (optional)
> An ornate engraved rectangular cartouche / plate border, antique woodcut, parchment +
> antique gold lines on transparent background, dithered, high contrast, leaving the
> center empty for text. Occult book-plate style.

---

When you drop the PNGs into `src/resources/`, I convert them (the build turns PNG → TXI)
and wire them into the corners / behind the clock.
