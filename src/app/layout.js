// Face layout — edit these (or paste the output of tools/layout.html) and rebuild.
// Coordinates are pixels on the 336x336 screen. Wings use x+y; the clock row and
// the labels are horizontally centered, so only their Y matters.
export const LAYOUT = {
  wings: {
    tl: { x: 16,  y: 16 },
    tr: { x: 196, y: 16 },
    bl: { x: 16,  y: 200 },
    br: { x: 196, y: 200 }
  },
  clockY: 135,   // top of the blackletter clock row
  statusY: 100,  // "next RC" line
  presetY: 235   // "Med" line
};
