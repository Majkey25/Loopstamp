/**
 * Loopstamp sample recording: a fictional bicycle navigation app.
 *
 * `drawDemo` is a pure function of time. The ride plays forward, then rewinds
 * in the last moments, so the five second loop has no cut. Everything that
 * never moves lives in one cached layer, which also keeps GIF frames small.
 */

export const DEMO_DURATION = 5;

const W = 1280;
const H = 720;
const TAU = Math.PI * 2;

const SANS = '"Avenir Next", "Segoe UI Variable Display", "Segoe UI", Inter, system-ui, sans-serif';
const SERIF = '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif';
const sans = (size, weight = 600) => `${weight} ${size}px ${SANS}`;
const serif = (size, style = "normal", weight = 600) => `${style} ${weight} ${size}px ${SERIF}`;

const C = {
  ink: "#12333c",
  muted: "#4f676b",
  paper: "#fffbf1",
  route: "#f03a17",
  routeAhead: "#ff9f82",
  routePale: "#ffd5c5",
  sun: "#ffd166",
  land: "#f8ebcf",
  sand: "#fbdc98",
  street: "#fffdf5",
  streetEdge: "#e4cfa8",
  grass: "#a9d08b",
  grassLight: "#c3de9f",
  tree: "#4f9a68",
  treeLight: "#77b878",
  foam: "#f1fdf8",
  sea: "#1795b4",
  // Painted wide to narrow along the coast, like depth lines on a sea chart.
  shallows: [[250, "#25a5be"], [168, "#43b9c7"], [98, "#6dcdcf"], [44, "#a0e2d7"]],
  roofs: ["#ecbd8a", "#e5a283", "#f3d29c", "#d69a7c", "#cfbf98", "#8fb8b4"],
};

// ---------------------------------------------------------------- helpers

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const lerp = (a, b, k) => a + (b - a) * k;
const rad = (degrees) => (degrees * Math.PI) / 180;
const easeOut = (k) => 1 - (1 - clamp01(k)) ** 3;
const easeInOut = (k) => {
  const v = clamp01(k);
  return v < 0.5 ? 4 * v ** 3 : 1 - (2 - 2 * v) ** 3 / 2;
};

function seededRandom(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let n = Math.imul(state ^ (state >>> 15), 1 | state);
    n = (n + Math.imul(n ^ (n >>> 7), 61 | n)) ^ n;
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
}

/** Catmull-Rom curve through `points`, returned as a dense polyline. */
function spline(points, steps = 12) {
  const out = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [points[i - 1] ?? points[i], points[i], points[i + 1], points[i + 2] ?? points[i + 1]];
    for (let s = 0; s < steps; s++) {
      const k = s / steps;
      out.push([0, 1].map((n) => 0.5 * (2 * b[n] + (c[n] - a[n]) * k
        + (2 * a[n] - 5 * b[n] + 4 * c[n] - d[n]) * k ** 2
        + (3 * b[n] - a[n] - 3 * c[n] + d[n]) * k ** 3)));
    }
  }
  out.push(points.at(-1));
  return out;
}

/** A slightly uneven ellipse, as if cut from paper. */
function blob(x, y, rx, ry, seed = 0) {
  return Array.from({ length: 48 }, (_, i) => {
    const a = (i / 48) * TAU;
    const r = 1 + 0.06 * Math.sin(3 * a + seed) + 0.035 * Math.sin(5 * a + seed * 2);
    return [x + Math.cos(a) * rx * r, y + Math.sin(a) * ry * r];
  });
}

function trace(ctx, points, close = false) {
  ctx.beginPath();
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  if (close) ctx.closePath();
}

function fillShape(ctx, points, color) {
  trace(ctx, points, true);
  ctx.fillStyle = color;
  ctx.fill();
}

function strokeLine(ctx, points, color, width) {
  trace(ctx, points);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function disc(ctx, x, y, r, color) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fillStyle = color;
  ctx.fill();
}

function text(ctx, value, x, y, { font, color = C.ink, align = "left", halo, maxWidth } = {}) {
  ctx.font = font;
  ctx.textAlign = align;
  ctx.textBaseline = "alphabetic";
  if (halo) {
    ctx.strokeStyle = halo;
    ctx.lineWidth = 7;
    ctx.strokeText(value, x, y, maxWidth);
  }
  ctx.fillStyle = color;
  ctx.fillText(value, x, y, maxWidth);
}

/** Draws a number in fixed digit cells so it never jitters. Returns its right edge. */
function figure(ctx, value, x, y, font, color = C.ink) {
  ctx.font = font;
  const cell = ctx.measureText("0").width;
  let cursor = x;
  for (const glyph of value) {
    const width = glyph === "." ? cell * 0.48 : cell;
    text(ctx, glyph, cursor + width / 2, y, { font, color, align: "center" });
    cursor += width;
  }
  return cursor;
}

// --------------------------------------------------------------- geography

/**
 * The town wraps around the bay, so it is laid out in bay coordinates: an angle
 * around the bay and a distance inland from the shoreline. Streets, houses and
 * the route share them and always line up.
 */
const BAY = { x: 985, y: 700 };
const PROMENADE = 34;
const BLOCK_ANGLE = 10.5;
const FIRST_STREET = 171;
const LAST_STREET = 284;
const RINGS = [PROMENADE, 92, 150, 212, 280, 352, 430, 515, 610];

const shoreRadius = (a) => 372 + 14 * Math.sin(3 * a + 1) + 7 * Math.sin(7 * a);
const swirl = (inland) => 0.05 * Math.sin(Math.max(0, inland - PROMENADE) / 95);

function shore(degrees, inland = 0) {
  const a = rad(degrees);
  const r = shoreRadius(a) + inland;
  const bent = a + swirl(inland);
  return [BAY.x + r * Math.cos(bent), BAY.y + r * Math.sin(bent)];
}

function range(from, to, step) {
  return Array.from({ length: Math.floor((to - from) / step + 1e-6) + 1 }, (_, i) => from + i * step);
}

const COAST = spline([
  ...range(166, 284, 4).map((a) => shore(a)),
  [1108, 374], [1148, 376], [1178, 342], [1172, 290], [1198, 240], [1190, 182], [1228, 120], [1250, 58], [1306, -30],
], 6);
const LAND = [...COAST, [300, -30], [300, 800]];
const RIVER = spline([[1012, -20], [984, 60], [1008, 130], [966, 200], [940, 268], [932, 336]]);

const FIG_PARK = { x: 816, y: 228, rx: 74, ry: 52, seed: 1 };
const ORCHARD = { x: 466, y: 424, rx: 62, ry: 62, seed: 4 };
const HILL = { x: 1114, y: 102, rx: 86, ry: 58, seed: 2 };
const HEADLAND = { x: 1128, y: 282, rx: 78, ry: 104, seed: 5 };
const GREENS = [FIG_PARK, ORCHARD, HILL, HEADLAND];
const ISLAND = { x: 1165, y: 606, rx: 62, ry: 36, seed: 3 };
const LIGHTHOUSE = { x: 1142, y: 346 };
const GELATO = { x: 600, y: 330 };

const inside = (x, y, shape, margin = 0) =>
  ((x - shape.x) / (shape.rx + margin)) ** 2 + ((y - shape.y) / (shape.ry + margin)) ** 2 < 1;

// ------------------------------------------------------------------- route

const TOTAL_KM = 9.6;
const ROUTE = measure(spline([
  shore(192, 209), shore(192, 150), shore(192, 92), shore(192.2, 54),
  ...range(195.5, 278, 5.5).map((a) => shore(a, PROMENADE)),
  [1084, 312], [1116, 334], [1126, 352],
]));

function measure(points) {
  const at = [0];
  for (let i = 1; i < points.length; i++) {
    at.push(at[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  }
  return { points, at, length: at.at(-1) };
}

function routeIndex(progress) {
  const target = clamp01(progress) * ROUTE.length;
  const next = ROUTE.at.findIndex((d) => d > target);
  return next < 0 ? ROUTE.points.length - 1 : next;
}

function routePoint(progress) {
  const i = routeIndex(progress);
  const [from, to] = [ROUTE.points[i - 1], ROUTE.points[i]];
  const span = ROUTE.at[i] - ROUTE.at[i - 1];
  const k = clamp01((clamp01(progress) * ROUTE.length - ROUTE.at[i - 1]) / span);
  return { x: lerp(from[0], to[0], k), y: lerp(from[1], to[1], k), heading: Math.atan2(to[1] - from[1], to[0] - from[0]) };
}

/** Share of the ride done at the route point closest to a place. */
function progressNear([x, y]) {
  const gaps = ROUTE.points.map((p) => Math.hypot(p[0] - x, p[1] - y));
  return ROUTE.at[gaps.indexOf(Math.min(...gaps))] / ROUTE.length;
}

const elevation = (p) => 0.14
  + 0.66 * Math.exp(-((p / 0.14) ** 2))
  + 0.17 * Math.exp(-(((p - 0.34) / 0.055) ** 2))
  + 0.27 * Math.exp(-(((p - 0.56) / 0.08) ** 2))
  + 0.84 * easeInOut((p - 0.68) / 0.36);

const PROFILE = range(0, 1, 1 / 96).map((p) => [p, elevation(p)]);

function climbLeft(progress) {
  let climb = 0;
  for (let i = 1; i < PROFILE.length; i++) {
    if (PROFILE[i][0] > progress) climb += Math.max(0, PROFILE[i][1] - PROFILE[i - 1][1]);
  }
  return Math.round(climb * 62);
}

// -------------------------------------------------------------------- time

const RIDE_SECONDS = 4.35;
const RIDE_FROM = 0.06;
const RIDE_TO = 0.95;

/** 0 to 1 while riding, then a quick rewind back to 0. */
const rideClock = (t) => (t < RIDE_SECONDS
  ? t / RIDE_SECONDS
  : 1 - easeInOut((t - RIDE_SECONDS) / (DEMO_DURATION - RIDE_SECONDS)));

const timeAt = (progress) => ((progress - RIDE_FROM) / (RIDE_TO - RIDE_FROM)) * RIDE_SECONDS;

const TURN = progressNear(shore(194, PROMENADE));
const BRIDGE = progressNear(shore(261, PROMENADE));
const STEPS = [
  { icon: "left", title: "Harbour Parade", lead: "Left in", until: TURN },
  { icon: "straight", title: "Follow the bay", lead: "Swan Bridge in", until: BRIDGE },
  { icon: "arrive", title: "Gull Point Light", lead: "Arriving in", until: 1 },
];
const STEP_CHANGES = [
  { at: timeAt(TURN), from: 0, to: 1 },
  { at: timeAt(BRIDGE), from: 1, to: 2 },
  { at: 4.55, from: 2, to: 0 },
];

function formatDistance(km) {
  return km >= 1 ? `${km.toFixed(1)} km` : `${Math.max(50, Math.round(km * 20) * 50)} m`;
}

// -------------------------------------------------------------- static map

function drawTree(ctx, x, y, r) {
  disc(ctx, x + r * 0.25, y + r * 0.35, r, "rgba(38, 84, 62, 0.28)");
  disc(ctx, x, y, r, C.tree);
  disc(ctx, x - r * 0.25, y - r * 0.28, r * 0.58, C.treeLight);
}

function drawSea(ctx) {
  ctx.fillStyle = C.sea;
  ctx.fillRect(0, 0, W, H);
  for (const [width, color] of C.shallows) strokeLine(ctx, COAST, color, width);

  ctx.setLineDash([3, 11]);
  ctx.beginPath();
  ctx.moveTo(...FERRY_LINE[0]);
  ctx.quadraticCurveTo(...FERRY_LINE[1], ...FERRY_LINE[2]);
  ctx.strokeStyle = C.foam;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.setLineDash([]);

  const { x, y, rx, ry, seed } = ISLAND;
  fillShape(ctx, blob(x, y, rx + 24, ry + 20, seed), "#43b9c7");
  fillShape(ctx, blob(x, y, rx + 11, ry + 9, seed), "#a0e2d7");
  fillShape(ctx, blob(x, y, rx, ry, seed), C.sand);
  fillShape(ctx, blob(x + 2, y - 2, rx - 12, ry - 10, seed), C.grass);
  for (const [dx, dy, r] of [[-30, -4, 9], [-16, -13, 10], [-14, 6, 8], [24, -12, 9], [36, 0, 8]]) {
    drawTree(ctx, x + dx, y + dy, r);
  }
  drawHouse(ctx, x + 8, y + 5, 20, 15, 0.1, "#fff3dc");
}

function drawHouse(ctx, x, y, w, h, angle, roof) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.fillStyle = "rgba(122, 88, 52, 0.24)";
  ctx.fillRect(-w / 2 + 2, -h / 2 + 2.5, w, h);
  ctx.fillStyle = roof;
  ctx.fillRect(-w / 2, -h / 2, w, h);
  ctx.fillStyle = "rgba(255, 255, 255, 0.34)";
  ctx.fillRect(-w / 2, -h / 2, w, h / 2);
  ctx.restore();
}

function drawStreets(ctx) {
  const rings = RINGS.map((d, i) => ({
    line: range(FIRST_STREET - 5, LAST_STREET, 1).map((a) => shore(a, d)),
    width: i % 3 === 0 ? 8 : 5,
  }));
  const lanes = range(FIRST_STREET, LAST_STREET, BLOCK_ANGLE).map((a, i) => ({
    line: range(PROMENADE, 620, 12).map((d) => shore(a, d)),
    width: i % 3 === 2 ? 8 : 5,
  }));
  const streets = [...rings, ...lanes];
  for (const { line, width } of streets) strokeLine(ctx, line, C.streetEdge, width + 4);
  for (const { line, width } of streets) strokeLine(ctx, line, C.street, width);
}

function drawHouses(ctx) {
  const random = seededRandom(20);
  for (let i = 0; i < RINGS.length - 1; i++) {
    for (const inland of [RINGS[i] + 17, RINGS[i + 1] - 17]) {
      let angle = FIRST_STREET - 4;
      while (angle < LAST_STREET - 1) {
        const radius = shoreRadius(rad(angle)) + inland;
        const w = 12 + random() * 7;
        const h = 11 + random() * 4;
        const roof = C.roofs[Math.floor(random() * C.roofs.length)];
        const kind = random();
        const [x, y] = shore(angle, inland);

        const lane = Math.round((angle - FIRST_STREET) / BLOCK_ANGLE) * BLOCK_ANGLE + FIRST_STREET;
        const onLane = rad(Math.abs(angle - lane)) * radius < 15;
        const onGreen = GREENS.some((green) => inside(x, y, green, 13));
        const onRiver = RIVER.some(([rx, ry]) => Math.hypot(rx - x, ry - y) < 27);
        if (!onLane && !onGreen && !onRiver) {
          if (kind < 0.13) drawTree(ctx, x, y, 5 + w * 0.14);
          else drawHouse(ctx, x, y, w, h, rad(angle + 90) + swirl(inland), roof);
        }
        angle += ((w + 6 + random() * 5) / radius) * (180 / Math.PI);
      }
    }
  }
}

function drawGreens(ctx) {
  const random = seededRandom(7);
  for (const green of GREENS) {
    const { x, y, rx, ry, seed } = green;
    fillShape(ctx, blob(x, y, rx + 5, ry + 5, seed), C.street);
    fillShape(ctx, blob(x, y, rx, ry, seed), C.grass);
  }

  // Trees sit around the rim, so the middle stays clear for a name.
  for (const [green, count] of [[FIG_PARK, 19], [HEADLAND, 20]]) {
    const spots = Array.from({ length: count }, (_, i) => {
      const a = ((i + random() * 0.7) / count) * TAU;
      const r = 0.78 + random() * 0.14;
      return [green.x + Math.cos(a) * green.rx * r, green.y + Math.sin(a) * green.ry * r, 5.5 + random() * 3.5];
    });
    const clearOfRoute = ([x, y]) => ROUTE.points.every((p) => Math.hypot(p[0] - x, p[1] - y) > 24);
    const clearOfName = ([, y]) => green !== FIG_PARK || Math.abs(y - FIG_PARK.y) > 20;
    spots.filter(clearOfRoute).filter(clearOfName).sort((a, b) => a[1] - b[1]).forEach((spot) => drawTree(ctx, ...spot));
  }

  for (let row = -2; row <= 2; row++) {
    for (let column = -2; column <= 2; column++) {
      const x = ORCHARD.x + column * 21 + row * 4;
      const y = ORCHARD.y + row * 21;
      if (inside(x, y, ORCHARD, -9)) drawTree(ctx, x, y, 7.5);
    }
  }

  [0.8, 0.58].forEach((size, i) => {
    fillShape(ctx, blob(HILL.x - i * 5, HILL.y - i * 4, HILL.rx * size, HILL.ry * size, HILL.seed), i ? "#dcebb8" : C.grassLight);
  });
}

function drawBeachLife(ctx) {
  ["#1a8a92", "#f5a524", "#e8588a", "#1a8a92", "#e8588a", "#f5a524", "#1a8a92"].forEach((color, i) => {
    const [x, y] = shore(203 + i * 4.1 + (i % 2), 7 + (i % 3) * 3);
    disc(ctx, x + 1.5, y + 2.5, 7, "rgba(122, 88, 52, 0.28)");
    disc(ctx, x, y, 7, "#ffffff");
    for (const a of [0, TAU / 3, (TAU * 2) / 3]) {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.arc(x, y, 7, a + i, a + i + TAU / 6);
      ctx.fillStyle = color;
      ctx.fill();
    }
  });

  const pier = [shore(243, 8), shore(243, -66)];
  strokeLine(ctx, pier, "#b98a5c", 11);
  strokeLine(ctx, pier, "#e9c590", 7);
  for (const [angle, out] of [[240.6, -32], [240.4, -54], [245.6, -32], [245.9, -54]]) {
    const [x, y] = shore(angle, out);
    ctx.beginPath();
    ctx.ellipse(x, y, 9, 4, rad(angle - 84), 0, TAU);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
  }
}

/** Sets a street name along the shoreline, one glyph at a time. */
function drawShoreName(ctx, name, centerAngle, inland) {
  const font = sans(26, 700);
  ctx.font = font;
  const radius = shoreRadius(rad(centerAngle)) + inland;
  const widths = [...name].map((glyph) => ctx.measureText(glyph).width + 1.2);
  let along = -widths.reduce((sum, w) => sum + w, 0) / 2;
  [...name].forEach((glyph, i) => {
    const angle = centerAngle + ((along + widths[i] / 2) / radius) * (180 / Math.PI);
    ctx.save();
    ctx.translate(...shore(angle, inland));
    ctx.rotate(rad(angle + 90));
    text(ctx, glyph, 0, 0, { font, align: "center" });
    ctx.restore();
    along += widths[i];
  });
}

function drawMapNames(ctx) {
  text(ctx, "Halcyon Bay", 902, 570, { font: serif(60, "italic", 500), color: C.foam, align: "center" });
  text(ctx, "Pip Island", ISLAND.x, 678, { font: serif(25, "italic"), color: C.foam, align: "center" });
  text(ctx, "Fig Park", FIG_PARK.x, FIG_PARK.y + 8, { font: sans(25, 700), color: "#1f5a42", align: "center" });
  text(ctx, "Fern Hill", HILL.x - 4, HILL.y + 7, { font: sans(25, 700), color: "#1f5a42", align: "center" });
  text(ctx, "Old Town", 492, 682, { font: sans(25, 700), color: "#7a5a3c", align: "center", halo: C.land });
  drawShoreName(ctx, "Harbour Parade", 217, -42);

  const km = ROUTE.length / TOTAL_KM;
  strokeLine(ctx, [[672, 690], [672, 698], [672 + km, 698], [672 + km, 690]], C.ink, 3);
  text(ctx, "1 km", 672 + km / 2, 688, { font: sans(20, 700), align: "center" });
}

function drawMap(ctx) {
  drawSea(ctx);
  ctx.save();
  trace(ctx, LAND, true);
  ctx.clip();
  ctx.fillStyle = C.land;
  ctx.fillRect(0, 0, W, H);
  strokeLine(ctx, RIVER, C.sand, 36);
  strokeLine(ctx, RIVER, "#a0e2d7", 25);
  drawStreets(ctx);
  drawHouses(ctx);
  drawGreens(ctx);
  strokeLine(ctx, COAST, C.sand, 36);
  strokeLine(ctx, RIVER.slice(-9), "#a0e2d7", 25);
  strokeLine(ctx, range(255, 268, 1).map((a) => shore(a, PROMENADE)), C.street, 9);
  ctx.restore();
  drawBeachLife(ctx);
  drawMapNames(ctx);
  strokeLine(ctx, ROUTE.points, "#ffffff", 22);
  strokeLine(ctx, ROUTE.points, C.routeAhead, 12);
}

// ------------------------------------------------------- static app chrome

const PANEL = 384;
const BANNER = { x: 412, y: 28, w: 472, h: 112, r: 28 };

function drawWheel(ctx, x, y, r) {
  ctx.strokeStyle = C.route;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.stroke();
  // Spokes end in a wave: a wheel rolling along the water.
  strokeLine(ctx, spline([[x - r, y + 2], [x - r / 2, y - 3], [x, y + 2], [x + r / 2, y + 7], [x + r, y + 2]], 6), C.route, 4);
}

function drawSun(ctx, x, y) {
  disc(ctx, x, y, 7.5, "#f5a524");
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    strokeLine(ctx, [12, 15.5].map((r) => [x + Math.cos(a) * r, y + Math.sin(a) * r]), "#f5a524", 3);
  }
}

function drawMara(ctx, x, y, r) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(r / 18, r / 18);
  disc(ctx, 0, 0, 18, "#ffffff");
  disc(ctx, 0, 0, 15.5, "#ffc24d");
  ctx.beginPath();
  ctx.arc(0, 0, 15.5, 0, TAU);
  ctx.clip();
  disc(ctx, 0, 19, 12, "#1a8a92");
  disc(ctx, 0, 3, 10.5, "#3c2230");
  disc(ctx, 0, 3, 7.8, "#c98960");
  ctx.beginPath();
  ctx.arc(0, 1, 9.8, Math.PI, TAU);
  ctx.closePath();
  ctx.fillStyle = C.route;
  ctx.fill();
  disc(ctx, -2.9, 4, 1.1, C.ink);
  disc(ctx, 2.9, 4, 1.1, C.ink);
  ctx.beginPath();
  ctx.arc(0, 5.4, 2.8, 0.3, Math.PI - 0.3);
  ctx.strokeStyle = C.ink;
  ctx.lineWidth = 1.3;
  ctx.stroke();
  ctx.restore();
}

function drawChrome(ctx) {
  ctx.fillStyle = "rgba(18, 51, 60, 0.14)";
  ctx.fillRect(PANEL, 0, 7, H);
  ctx.fillStyle = C.paper;
  ctx.fillRect(0, 0, PANEL, H);

  drawWheel(ctx, 51, 50, 14);
  text(ctx, "Saltway", 76, 60, { font: sans(29, 700) });
  drawSun(ctx, 288, 50);
  text(ctx, "21°", 350, 60, { font: sans(28), align: "right" });

  text(ctx, "The long way", 34, 134, { font: serif(50), maxWidth: 316 });
  text(ctx, "to the light", 34, 186, { font: serif(50, "italic"), maxWidth: 316 });
  drawMara(ctx, 55, 229, 20);
  text(ctx, "Riding with Mara", 86, 238, { font: sans(25), color: C.muted });

  const { x, y, w, h, r } = BANNER;
  ctx.fillStyle = "rgba(18, 51, 60, 0.18)";
  ctx.beginPath();
  ctx.roundRect(x, y + 6, w, h, r);
  ctx.fill();
  ctx.fillStyle = C.ink;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function drawStaticLayer(ctx) {
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  drawMap(ctx);
  drawChrome(ctx);
}

// -------------------------------------------------------------- moving map

const FERRY_LINE = [[862, 440], [1084, 438], [1116, 560]];

const WAVES = (() => {
  const random = seededRandom(11);
  const waves = [];
  while (waves.length < 17) {
    const x = 690 + random() * 560;
    const y = 400 + random() * 300;
    const open = Math.hypot(x - BAY.x, y - BAY.y) < 285 || (x > 1210 && y > 400);
    const onName = x > 700 && x < 1085 && y > 495 && y < 605;
    const onScale = x < 800 && y > 650;
    const crowded = waves.some((wave) => Math.hypot(wave.x - x, wave.y - y) < 62);
    if (open && !onName && !onScale && !crowded && !inside(x, y, ISLAND, 50)) waves.push({ x, y, phase: random() * TAU });
  }
  return waves;
})();

function drawWaves(ctx, t) {
  ctx.globalAlpha = 0.6;
  for (const { x, y, phase } of WAVES) {
    const dx = 4 * Math.sin((t / DEMO_DURATION) * TAU + phase);
    ctx.beginPath();
    ctx.moveTo(x - 15 + dx, y);
    ctx.quadraticCurveTo(x - 7.5 + dx, y - 7, x + dx, y);
    ctx.quadraticCurveTo(x + 7.5 + dx, y - 7, x + 15 + dx, y);
    ctx.strokeStyle = C.foam;
    ctx.lineWidth = 2.6;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

function drawSailboat(ctx, x, y, size, sail, t, phase) {
  ctx.save();
  ctx.translate(x, y + 1.5 * Math.sin((t / DEMO_DURATION) * TAU * 2 + phase));
  ctx.rotate(0.05 * Math.sin((t / DEMO_DURATION) * TAU * 2 + phase + 1));
  ctx.scale(size, size);
  strokeLine(ctx, [[-30, 9], [-19, 9]], "rgba(241, 253, 248, 0.75)", 2.6);
  strokeLine(ctx, [[0, 4], [0, -32]], C.ink, 2.4);
  fillShape(ctx, [[3, -31], [20, -1], [3, -1]], sail);
  fillShape(ctx, [[-3, -25], [-14, -1], [-3, -1]], "#ffffff");
  fillShape(ctx, [[-18, 3], [22, 3], [14, 12], [-12, 12]], C.ink);
  ctx.restore();
}

function drawFerry(ctx, clock) {
  const k = 0.2 + clock * 0.5;
  const [a, b, c] = FERRY_LINE;
  const [x, y] = [0, 1].map((n) => (1 - k) ** 2 * a[n] + 2 * k * (1 - k) * b[n] + k ** 2 * c[n]);
  ctx.save();
  ctx.translate(x, y);
  strokeLine(ctx, [[-50, 9], [-32, 9]], C.foam, 3);
  strokeLine(ctx, [[-42, 15], [-26, 15]], C.foam, 3);
  ctx.fillStyle = C.route;
  ctx.fillRect(-9, -24, 8, 11);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(-18, -14, 34, 14);
  for (const dx of [-13, -3, 7]) {
    ctx.fillStyle = "#1795b4";
    ctx.fillRect(dx, -10, 6, 5);
  }
  fillShape(ctx, [[-27, 0], [31, 0], [22, 14], [-21, 14]], C.ink);
  strokeLine(ctx, [[-23, 4], [25, 4]], C.sun, 2.6);
  ctx.restore();
}

function drawGulls(ctx, t, clock) {
  for (const [x, y, size, phase] of [[1196, 442, 1, 0], [1232, 470, 0.8, 1.7], [1222, 414, 0.7, 3.1]]) {
    const lift = 5 + 4 * Math.sin((t / DEMO_DURATION) * TAU * 7 + phase);
    ctx.save();
    ctx.translate(x + clock * 26, y - clock * 44);
    ctx.scale(size, size);
    ctx.beginPath();
    ctx.moveTo(-15, -lift);
    ctx.quadraticCurveTo(-6, -lift - 3, 0, 1);
    ctx.quadraticCurveTo(6, -lift - 3, 15, -lift);
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.restore();
  }
}

function drawLighthouse(ctx, t) {
  const { x, y } = LIGHTHOUSE;
  const lamp = y - 74;
  const turn = (t / DEMO_DURATION) * TAU;
  ctx.fillStyle = "rgba(255, 240, 168, 0.62)";
  for (const a of [turn, turn + Math.PI]) {
    ctx.beginPath();
    ctx.moveTo(x, lamp);
    ctx.arc(x, lamp, 66, a - 0.2, a + 0.2);
    ctx.closePath();
    ctx.fill();
  }

  const halfWidth = (up) => lerp(15, 9, up / 66);
  const band = (from, to) => [
    [x - halfWidth(from), y - from], [x + halfWidth(from), y - from],
    [x + halfWidth(to), y - to], [x - halfWidth(to), y - to],
  ];
  ctx.beginPath();
  ctx.ellipse(x + 5, y + 1, 23, 6, 0, 0, TAU);
  ctx.fillStyle = "rgba(38, 84, 62, 0.34)";
  ctx.fill();
  fillShape(ctx, band(0, 66), "#ffffff");
  fillShape(ctx, band(12, 27), C.route);
  fillShape(ctx, band(42, 56), C.route);
  ctx.fillStyle = C.ink;
  ctx.fillRect(x - 13, y - 69, 26, 5);
  ctx.fillRect(x - 8, y - 82, 16, 14);
  ctx.fillStyle = C.sun;
  ctx.fillRect(x - 5, y - 80, 10, 11);
  ctx.beginPath();
  ctx.arc(x, y - 82, 10, Math.PI, TAU);
  ctx.fillStyle = C.route;
  ctx.fill();
}

function drawRiddenRoute(ctx, progress) {
  const end = routePoint(progress);
  strokeLine(ctx, [...ROUTE.points.slice(0, routeIndex(progress)), [end.x, end.y]], C.route, 14);

  for (const km of [3, 6]) {
    const { x, y } = routePoint(km / TOTAL_KM);
    disc(ctx, x, y, 16, C.ink);
    disc(ctx, x, y, 13, "#ffffff");
    text(ctx, String(km), x, y + 7, { font: sans(20, 700), align: "center" });
  }

  const [x, y] = ROUTE.points[0];
  disc(ctx, x, y, 21, "#ffffff");
  disc(ctx, x, y, 17, C.route);
  fillShape(ctx, [[x - 10, y], [x, y - 10], [x + 10, y], [x + 7, y], [x + 7, y + 8], [x - 7, y + 8], [x - 7, y]], "#ffffff");
}

/** White cyclist, drawn around the middle of the bike, with turning pedals. */
function drawCyclist(ctx, pedal) {
  const hip = [-4, -6];
  const line = (...points) => strokeLine(ctx, points, "#ffffff", 2.7);
  for (const x of [-10, 10]) {
    ctx.beginPath();
    ctx.arc(x, 7, 6.6, 0, TAU);
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }
  line([-10, 7], [-5, -2], [6, -2], [10, 7]);
  line([-5, -2], [0, 7], [6, -2]);
  for (const a of [pedal, pedal + Math.PI]) {
    const foot = [Math.cos(a) * 3.6, 7 + Math.sin(a) * 3.6];
    const knee = [(hip[0] + foot[0]) / 2 + 4.5, (hip[1] + foot[1]) / 2 - 1.5];
    strokeLine(ctx, [hip, knee, foot], a === pedal ? C.sun : "#ffffff", 2.9);
  }
  strokeLine(ctx, [hip, [3.5, -13]], C.sun, 5);
  line([3.5, -12], [8, -4]);
  disc(ctx, 7, -18, 3.9, "#ffffff");
}

function drawRiders(ctx, t, clock, progress) {
  const mara = routePoint(progress - 0.06);
  const { x, y, heading } = routePoint(progress);

  const pulse = (t / 1.25) % 1;
  ctx.globalAlpha = 0.42 * (1 - pulse);
  disc(ctx, x, y, 30 + 26 * easeOut(pulse), C.route);
  ctx.globalAlpha = 1;

  if (progress > 0.075) drawMara(ctx, mara.x, mara.y, 19);

  ctx.save();
  ctx.translate(x, y);
  disc(ctx, 2, 5, 32, "rgba(18, 51, 60, 0.24)");
  ctx.save();
  ctx.rotate(heading);
  fillShape(ctx, [[18, -25], [50, 0], [18, 25]], "#ffffff");
  ctx.restore();
  disc(ctx, 0, 0, 32, "#ffffff");
  ctx.save();
  ctx.rotate(heading);
  fillShape(ctx, [[20, -16], [42, 0], [20, 16]], C.ink);
  ctx.restore();
  disc(ctx, 0, 0, 27, C.ink);
  ctx.translate(-0.5, 3);
  drawCyclist(ctx, clock * TAU * 7);
  ctx.restore();
}

function drawGelatoStop(ctx, t) {
  const { x, y } = GELATO;
  disc(ctx, x, y, 9, "#ffffff");
  disc(ctx, x, y, 5.5, "#e8588a");

  const shown = Math.min(easeOut((t - 1.25) / 0.28), 1 - easeOut((t - 3.45) / 0.2));
  if (shown <= 0) return;
  ctx.save();
  ctx.globalAlpha = shown;
  ctx.translate(x, y - 12);
  ctx.scale(lerp(0.9, 1, shown), lerp(0.9, 1, shown));
  for (const [dy, color] of [[5, "rgba(18, 51, 60, 0.18)"], [0, C.paper]]) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(-148, -98 + dy, 290, 84, 24);
    ctx.fill();
    fillShape(ctx, [[-13, -16 + dy], [13, -16 + dy], [0, dy]], color);
  }
  fillShape(ctx, [[-124, -54], [-96, -54], [-110, -24]], "#e0a15c");
  disc(ctx, -117, -59, 9.5, "#ff9fb8");
  disc(ctx, -103, -59, 9.5, "#8fdcc4");
  disc(ctx, -110, -70, 9.5, "#fff0c9");
  disc(ctx, -106, -80, 3.6, C.route);
  text(ctx, "Gelato stop?", -80, -60, { font: sans(29, 700), maxWidth: 206 });
  text(ctx, "Mara already said yes", -80, -31, { font: sans(21), color: C.muted, maxWidth: 206 });
  ctx.restore();
}

// -------------------------------------------------------------- moving app

function drawStepIcon(ctx, icon) {
  const line = (...points) => strokeLine(ctx, points, C.sun, 8.5);
  if (icon === "left") {
    line([17, 29], [17, -6], [12, -14], [3, -17], [-20, -17]);
    line([-7, -31], [-21, -17], [-7, -3]);
  } else if (icon === "straight") {
    line([0, 30], [0, -28]);
    line([-17, -12], [0, -29], [17, -12]);
  } else {
    line([-14, 30], [-14, -28]);
    fillShape(ctx, [[-10, -29], [23, -17], [-10, -3]], C.sun);
  }
}

function drawStep(ctx, step, progress) {
  const left = formatDistance(Math.max(0, step.until - progress) * TOTAL_KM);
  ctx.save();
  ctx.translate(470, 84);
  drawStepIcon(ctx, step.icon);
  ctx.restore();
  text(ctx, `${step.lead} ${left}`, 524, 72, { font: sans(26), color: C.sun, maxWidth: 336 });
  text(ctx, step.title, 523, 115, { font: sans(41, 700), color: "#ffffff", maxWidth: 338 });
}

function drawDirections(ctx, t, progress) {
  const change = STEP_CHANGES.findLast(({ at }) => t >= at) ?? { at: -1, to: 0, from: 0 };
  const k = easeOut((t - change.at) / 0.3);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(BANNER.x, BANNER.y, BANNER.w, BANNER.h, BANNER.r);
  ctx.clip();
  for (const [step, offset, alpha] of [[change.from, -46 * k, 1 - 2 * k], [change.to, 46 * (1 - k), 2 * k - 1]]) {
    if (alpha <= 0) continue;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(0, offset);
    drawStep(ctx, STEPS[step], progress);
    ctx.restore();
  }
  ctx.restore();
}

function drawRideStats(ctx, clock, progress) {
  const kmLeft = TOTAL_KM * (1 - progress);
  const edge = figure(ctx, kmLeft.toFixed(1), 30, 388, sans(152, 700));
  text(ctx, "to go", edge + 12, 338, { font: sans(27), color: C.muted });
  text(ctx, "km", edge + 11, 388, { font: sans(50, 700) });

  const stats = [
    { x: 35, value: Math.ceil((kmLeft / 18) * 60), unit: "min", note: "there by 6:42" },
    { x: 214, value: Math.round(18 + 1.8 * Math.sin(clock * 9)), unit: "km/h", note: "easy pace" },
  ];
  for (const { x, value, unit, note } of stats) {
    const end = figure(ctx, String(value), x, 458, sans(48, 700));
    text(ctx, unit, end + 7, 458, { font: sans(27) });
    text(ctx, note, x, 489, { font: sans(22), color: C.muted });
  }
}

function drawElevation(ctx, progress) {
  const at = (p, h) => [p * PANEL, 716 - h * 138];
  const hills = [...PROFILE.map(([p, h]) => at(p, h)), [PANEL, H], [0, H]];
  fillShape(ctx, hills, C.routePale);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 500, progress * PANEL, H - 500);
  ctx.clip();
  fillShape(ctx, hills, C.route);
  ctx.restore();

  const [x, y] = at(progress, elevation(progress));
  strokeLine(ctx, [[x, y], [x, H]], C.ink, 3);
  disc(ctx, x, y, 11, C.ink);
  disc(ctx, x, y, 6, "#ffffff");
  text(ctx, `${climbLeft(progress)} m still to climb`, 35, 549, { font: sans(25) });
}

// -------------------------------------------------------------- entry point

const layers = new Map();

/** The static artwork rendered at the exact pixel size of the target canvas. */
function staticLayer(pixelWidth, pixelHeight) {
  const key = `${pixelWidth}x${pixelHeight}`;
  let layer = layers.get(key);
  if (!layer) {
    layer = new OffscreenCanvas(pixelWidth, pixelHeight);
    const ctx = layer.getContext("2d");
    ctx.scale(pixelWidth / W, pixelHeight / H);
    drawStaticLayer(ctx);
    if (layers.size >= 3) layers.delete(layers.keys().next().value);
    layers.set(key, layer);
  }
  return layer;
}

/**
 * Draws one whole frame. The same time always gives the same picture.
 *
 * @param {CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D} ctx
 * @param {number} timeSeconds Any time; it wraps every DEMO_DURATION seconds.
 * @param {number} width Target width in the current coordinate system.
 * @param {number} height Target height in the current coordinate system.
 */
export function drawDemo(ctx, timeSeconds, width, height) {
  const t = ((timeSeconds % DEMO_DURATION) + DEMO_DURATION) % DEMO_DURATION;
  const clock = rideClock(t);
  const progress = lerp(RIDE_FROM, RIDE_TO, clock);

  ctx.save();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.setLineDash([]);
  ctx.scale(width / W, height / H);

  if (typeof OffscreenCanvas === "undefined") {
    drawStaticLayer(ctx);
  } else {
    const { a, b, c, d } = ctx.getTransform();
    const layer = staticLayer(Math.max(1, Math.round(W * Math.hypot(a, b))), Math.max(1, Math.round(H * Math.hypot(c, d))));
    ctx.drawImage(layer, 0, 0, W, H);
  }

  drawWaves(ctx, t);
  drawFerry(ctx, clock);
  drawSailboat(ctx, 846 + clock * 52, 652, 1.15, C.sun, t, 0);
  drawSailboat(ctx, 1010 + clock * 30, 668, 0.85, "#ff8a70", t, 2);
  drawSailboat(ctx, 1222 - clock * 18, 524, 0.95, "#ffffff", t, 4);
  drawRiddenRoute(ctx, progress);
  drawLighthouse(ctx, t);
  drawGulls(ctx, t, clock);
  drawRiders(ctx, t, clock, progress);
  drawGelatoStop(ctx, t);
  drawDirections(ctx, t, progress);
  drawRideStats(ctx, clock, progress);
  drawElevation(ctx, progress);
  ctx.restore();
}
