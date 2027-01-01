/**
 * The padlock drawn on the warning for a site whose certificate can't be trusted: cut open, with the wrong key in it.
 * Each pin rides on the key's cuts. The lock would turn only if every joint between a key pin and its driver met the
 * line at the plug's edge, and with this key none do. It's pulled half out, tried again, and still won't turn.
 */
import type { Cycle } from "./cycle-art";
import { box, dots, ease, face, line, n, ring, solid, type Point } from "./flat";
import { standingView } from "./frame";

const CX = 150;
/** The body, and the part of it that's cut away. */
const BODY = { x: 96, y: 84, w: 108, h: 86 };
const FLOOR = BODY.y + BODY.h;
const CUT = { x: 126, y: 95, w: 64, h: 66 };
/** The plug's two sides. The right one is the line the joints have to meet. */
const PLUG = 135;
const SHEAR = 167;
/** Where the key's tip is when it's all the way in, and its two long edges. */
const TIP = 101;
const SPINE = 143;
const EDGE = 157;

/** One per pin, from the tip: how far down its chamber is, how deep this key is cut there, and how deep the right one is. */
const PINS = [
  { y: 107, cut: 5, right: 3 },
  { y: 117.5, cut: 2, right: 5 },
  { y: 128, cut: 4, right: 2 },
  { y: 138.5, cut: 1, right: 6 },
  { y: 149, cut: 6, right: 4 },
];
const HALF = 3;
const DRIVER = 11;
/** How far a key pin reaches into the empty keyway, as a cut. */
const LOOSE = 11;
const BACK = CUT.x + CUT.w - 2;

/** The key's edge, as [distance from the tip, depth of cut]. */
const PROFILE: Point[] = [[0, LOOSE], ...PINS.flatMap(({ y, cut }): Point[] => [[y - TIP - 1.8, cut], [y - TIP + 1.8, cut]]), [55, 0], [72, 0]];

function depth(s: number): number {
  if (s <= 0) return LOOSE;
  const i = PROFILE.findIndex(([at]) => at >= s);
  if (i < 0) return 0;
  const [b, to] = PROFILE[i]!;
  const [a, from] = PROFILE[i - 1]!;
  return from + ((to - from) * (s - a)) / (b - a);
}
/** The cut a pin's rounded tip rests on, with the key drawn back by `out`: the shallowest under it. */
const under = (y: number, out: number) => Math.min(...[-1.2, -0.6, 0, 0.6, 1.2].map((d) => depth(y + d - TIP - out)));

const shift = (x: number) => `translate(${n(x)} 0)`;
const coil = (length: number, y: number) => {
  const turns = 5;
  const points = Array.from({ length: turns * 2 + 1 }, (_, i) => `${n(BACK - length + (length * i) / (turns * 2))} ${n(y + (i % 2 ? 2.2 : -2.2))}`);
  return `M${points.join("L")}`;
};

/** Where a pin's parts are, with the key drawn back by `out`. */
function pinAt({ y, right }: (typeof PINS)[number], out: number) {
  const tip = EDGE - under(y, out);
  const joint = tip + (SHEAR - EDGE) + right;
  return { tip, joint, spring: coil(BACK - joint - DRIVER, y) };
}

const SHACKLE = "M112 88V62A38 38 0 0 1 188 62V88H174V62A24 24 0 0 0 126 62V88Z";
const shackle = [
  solid(SHACKLE, { shade: 1, tone: "hi", inner: face("M114.5 88V62A35.5 35.5 0 0 1 185.5 62V88H179.5V62A29.5 29.5 0 0 0 120.5 62V88Z", 3) + face("M117 88V62A33 33 0 0 1 183 62V88H181V62A31 31 0 0 0 119.5 62V88Z", "top") }),
  line("M112 72H126M174 72H188"),
  ...[109, 171].map((x) => solid(box(x, 80, 20, 6, 1.6), { shade: 2 }) + line(`M${x} 83H${x + 20}`)),
].join("");

const shell = box(BODY.x, BODY.y, BODY.w, BODY.h, 9);
/** The plates a padlock like this is built up from, their seams running from its sides to the cutaway. */
const seams = Array.from({ length: 11 }, (_, i) => 91 + i * 7)
  .filter((y) => y < FLOOR - 4)
  .map((y) => (y > CUT.y && y < CUT.y + CUT.h ? `M${BODY.x} ${y}H${CUT.x}M${CUT.x + CUT.w} ${y}H${BODY.x + BODY.w}` : `M${BODY.x} ${y}H${BODY.x + BODY.w}`))
  .join("");
const rivets: Point[] = [[103, 94.5], [103, 159.5], [199, 94.5], [199, 159.5]];
const keyway = `M142 ${CUT.y}H158V${FLOOR}H142Z`;
const chambers = PINS.map(({ y }) => box(SHEAR - 9, y - HALF - 0.7, BACK - SHEAR + 9, HALF * 2 + 1.4, 0.8)).join("");

const body = [
  solid(shell, {
    shade: 0,
    tone: "hi",
    inner: ([[0.95, 1], [0.86, 2], [0.72, 3]] as const).map(([k, s]) => `<g transform="translate(${CX} 0) scale(${k} 1) translate(${-CX} 0)">${face(shell, s)}</g>`).join("") + line(seams),
  }),
  rivets.map(([x, y]) => solid(ring(x, y, 2.2), { shade: "top" })).join(""),
  dots(rivets, 0.6, "hi"),
  // The edge of the cut, the lock's inside, and the plug with the keyway down its middle.
  solid(box(CUT.x - 2.5, CUT.y - 2.5, CUT.w + 5, CUT.h + 5, 3.5), { shade: 2 }),
  solid(box(CUT.x, CUT.y, CUT.w, CUT.h, 1.5), { shade: 0 }),
  solid(box(PLUG, CUT.y, SHEAR - PLUG, CUT.h, 0.5), { shade: "top" }),
  line(`M138 ${CUT.y}V${CUT.y + CUT.h}`),
  `<path class="fc-cavity" data-depth="0" d="${keyway}${chambers}"/>`,
  `<path class="fc-cavity" data-depth="0" d="M142.4 ${FLOOR - 1}H157.6V${FLOOR + 0.6}H142.4Z"/>`,
  line(`M142 ${FLOOR}V${CUT.y}M158 ${CUT.y}V${FLOOR}`, "mid"),
  line(chambers, "lo"),
  // What holds the plug in, on its plain side.
  solid(box(128, 103, 7, 9, 1), { shade: 3 }),
  solid(box(128, 144, 7, 9, 1), { shade: 3 }),
  dots([[131.5, 107.5], [131.5, 148.5]], 0.7),
].join("");

/** The key, its tip at the top. Its bow is drawn apart, as that's the part that shows it being turned. */
const SHOULDER = TIP + 71;
const BLADE = `M${SPINE} ${TIP + 4}L${EDGE - LOOSE} ${TIP}${PROFILE.slice(1).map(([s, d]) => `L${EDGE - d} ${n(TIP + s)}`).join("")}V${SHOULDER}H${SPINE}Z`;
const BOW = SHOULDER + 21;
const blade = solid(BLADE, { lit: true, tone: "lit" }) + line(`M146.2 ${TIP + 6}V${SHOULDER}M148.4 ${TIP + 8}V${SHOULDER}`, "mid");
const bow = [
  solid(box(139, SHOULDER - 0.5, 22, 5.5, 1.4), { lit: true, tone: "lit" }),
  `<path class="iso-fill" d="${ring(CX, BOW, 17)}"/><path class="iso-top" fill-rule="evenodd" d="${ring(CX, BOW, 17)}${ring(CX, BOW + 7.5, 4.2)}"/>`,
  line(ring(CX, BOW, 17), "lit"),
  line(ring(CX, BOW, 14.2), "mid"),
  solid(ring(CX, BOW + 7.5, 4.2), { shade: 0, tone: "hi" }),
  line(`M143 ${BOW - 5}H157M143 ${BOW - 2}H157`, "lo"),
  dots([[143, BOW - 5], [157, BOW - 5], [143, BOW - 2], [157, BOW - 2]], 0.5),
].join("");

const pins = PINS.map((pin) => {
  const { tip, joint, spring } = pinAt(pin, 0);
  const { y, right } = pin;
  const length = SHEAR - EDGE + right;
  const [top, low] = [y - HALF, y + HALF];
  return `<g data-pin><path data-spring class="iso-line" data-tone="mid" d="${spring}"/><g data-key-pin transform="${shift(tip)}">${solid(`M0 ${y - 1}L2.6 ${top}H${length}V${low}H2.6L0 ${y + 1}Z`, { shade: "top", tone: "hi" })}${line(`M2.6 ${top}V${low}`)}</g><g data-driver transform="${shift(joint)}">${solid(box(0, top, DRIVER, HALF * 2, 0.5), { shade: 2, tone: "mid" })}${line(`M3 ${top}V${low}M8 ${top}V${low}`)}<path data-miss class="iso-line" style="stroke:var(--destructive);stroke-width:1.8px" opacity="0" d="M0 ${top}V${low}"/></g></g>`;
}).join("");

const art = [
  `<ellipse class="iso-halo" cx="${CX}" cy="174" rx="52" ry="6"/>`,
  shackle,
  body,
  `<g data-key>${blade}<g data-bow>${bow}</g></g>`,
  pins,
  line(`M${SHEAR} ${CUT.y}V${CUT.y + CUT.h}`, "hi"),
].join("");

/** When the key is drawn back, pushed in again and turned (ms). */
const OUT = [0, 650] as const;
const IN = [800, 1350] as const;
const TURNS = [1650, 2150] as const;
const TURN = 380;
const RUN = 3600;
/** How far it's drawn back. */
const PULL = 21;

const during = (t: number, [from, to]: readonly [number, number]) => ease((t - from) / (to - from));
/** How hard the key is being turned, 0 to 1. It stops dead against the pins, then is let go. */
const turning = (t: number) => TURNS.reduce((sum, from) => sum + ease((t - from) / 90) * (1 - ease((t - from - 190) / (TURN - 190))), 0);
/** How red the joints are: from the first turn until a while after the second. */
const red = (t: number) => ease((t - TURNS[0]) / 90) * (1 - ease((t - 2850) / 650));

export const PADLOCK: Cycle = {
  // With room below for the key to be drawn back into.
  view: standingView(24, BOW + 28, CX),
  art,
  label: "A padlock cut open, with a key in it that doesn't fit",
  first: 900,
  run: RUN,
  quiet: 2600,
  still: 2700,
  parts: (svg) => {
    const key = svg.querySelector("[data-key]")!;
    const bowPart = svg.querySelector("[data-bow]")!;
    const moving = [...svg.querySelectorAll("[data-pin]")].map((pin) => ["key-pin", "driver", "spring", "miss"].map((name) => pin.querySelector(`[data-${name}]`)!));
    return (t) => {
      const out = PULL * (during(t, OUT) - during(t, IN));
      key.setAttribute("transform", `translate(0 ${n(out)})`);
      // Turned away from us a little, so it looks narrower.
      bowPart.setAttribute("transform", `translate(${CX} 0) scale(${(1 - 0.1 * turning(t)).toFixed(3)} 1) translate(${-CX} 0)`);
      const shown = red(t).toFixed(2);
      moving.forEach(([keyPin, driver, spring, miss], i) => {
        const at = pinAt(PINS[i]!, out);
        keyPin!.setAttribute("transform", shift(at.tip));
        driver!.setAttribute("transform", shift(at.joint));
        spring!.setAttribute("d", at.spring);
        miss!.setAttribute("opacity", shown);
      });
    };
  },
};
