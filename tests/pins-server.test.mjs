import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);

const V = await load("/server/visual.ts");
const S = await load("/server/pins.ts");
const P = await load("/shared/pins.ts");
const C = await load("/shared/pin-contracts.ts");

/** A daemon with one agent: its metadata, what it was sent and what was appended to its chat. */
function fakePaseo(agent) {
  const log = { sent: [], appended: [], failSend: false };
  const a = { status: "idle", metadata: {}, ...agent };
  return {
    log,
    agent: a,
    paseo: {
      agents: {
        ref: () => ({
          refresh: async () => null,
          current: () => ({ ...a, metadata: JSON.parse(JSON.stringify(a.metadata)) }),
          setMetadata: async (patch) => {
            for (const [k, v] of Object.entries(patch)) {
              if (v === null) delete a.metadata[k];
              else a.metadata[k] = JSON.parse(JSON.stringify(v));
            }
          },
          send: async (text, opts) => {
            if (log.failSend) throw new Error("boom");
            log.sent.push({ text, opts });
          },
          timeline: { append: async (item) => void log.appended.push(item) },
        }),
      },
    },
  };
}

const png = (w, h, rgb) => {
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) rgba.set([...rgb, 255], i * 4);
  return S.encodePng({ width: w, height: h, rgba });
};
const pin = (id, frame, x, y, extra = {}) => ({ id, frame, x, y, text: `note ${id}`, ...extra });

async function folder(files) {
  const cwd = await mkdtemp(join(tmpdir(), "faro-pins-"));
  await mkdir(join(cwd, ".faro", "shots"), { recursive: true });
  for (const [name, data] of Object.entries(files)) await writeFile(join(cwd, ".faro", "shots", name), data);
  return cwd;
}

test("setPins keeps a card's pins on the agent and forgets them when emptied", async () => {
  const f = fakePaseo({ cwd: "/x" });
  await V.setPins(f.paseo, "a1", "c1", [pin("p1", "after", 0.2, 0.3), pin("bad", "nowhere", 1, 1)]);
  assert.deepEqual(f.agent.metadata[C.VISUAL_PINS_META].c1.map((p) => p.id), ["p1"]);
  await V.setPins(f.paseo, "a1", "c2", [pin("q1", "before", 0.5, 0.5)]);
  assert.deepEqual(Object.keys(f.agent.metadata[C.VISUAL_PINS_META]), ["c1", "c2"]);
  await V.setPins(f.paseo, "a1", "c1", []);
  assert.deepEqual(Object.keys(f.agent.metadata[C.VISUAL_PINS_META]), ["c2"]);
});

test("setPins keeps the pins of the newest twelve cards only", async () => {
  const f = fakePaseo({ cwd: "/x" });
  for (let i = 0; i < 15; i++) await V.setPins(f.paseo, "a1", `c${i}`, [pin("p", "after", 0.1, 0.1)]);
  const keys = Object.keys(f.agent.metadata[C.VISUAL_PINS_META]);
  assert.equal(keys.length, 12);
  assert.equal(keys.at(-1), "c14");
  assert.ok(!keys.includes("c0"));
});

test("sendPins attaches the marked frames, writes every note, clears the pins and leaves a card", async () => {
  const cwd = await folder({ "c1-before.png": png(200, 125, [10, 10, 10]), "c1-after.png": png(200, 125, [30, 30, 30]) });
  try {
    const f = fakePaseo({ cwd, metadata: { [C.VISUAL_PINS_META]: { c1: [pin("a", "after", 0.5, 0.5, { text: "Larger button" }), pin("b", "before", 0.2, 0.2), pin("c", "after", 0.8, 0.8)], other: [pin("z", "after", 0.1, 0.1)] } } });
    const out = await V.sendPins(f.paseo, "a1", "c1");
    assert.deepEqual(out, { message: "Sent 3 pins.", sent: 3 });
    const { text, opts } = f.log.sent[0];
    assert.match(text, /^Look at these 3 pins\./);
    assert.match(text, /Pin 1 on After, 50% across and 50% down \(x 100, y 63 px\):\n {2}Larger button/);
    assert.match(text, /Pin 2 on Before/);
    assert.match(text, /marked pictures are attached/);
    // Both frames travel, each a real PNG with its pins drawn: the after frame changed where pin 1 sits.
    assert.equal(opts.images.length, 2);
    const after = S.decodePng(Buffer.from(opts.images[1].data, "base64"));
    assert.equal(after.width, 200);
    const i = (63 * 200 + 100) * 4;
    assert.notDeepEqual([...after.rgba.slice(i, i + 3)], [30, 30, 30]);
    assert.equal(opts.activeTurnBehavior, undefined);
    // The card keeps every pin of its frames with the number it carried; the pins of the card are gone.
    const card = f.log.appended[0];
    assert.equal(card.kind, C.PINS_KIND);
    assert.deepEqual(card.data.frames.map((fr) => [fr.frame, fr.file, fr.pins.map((p) => p.n)]), [["before", "c1-before.png", [2]], ["after", "c1-after.png", [1, 3]]]);
    assert.ok(C.pinsCard.safeParse(card.data).success);
    assert.deepEqual(Object.keys(f.agent.metadata[C.VISUAL_PINS_META]), ["other"]);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("sendPins steers a running turn instead of interrupting it, and uses your own words", async () => {
  const cwd = await folder({ "c1-after.png": png(50, 50, [0, 0, 0]) });
  try {
    const f = fakePaseo({ cwd, status: "running", metadata: { [C.VISUAL_PINS_META]: { c1: [pin("a", "after", 0.5, 0.5)] } } });
    await V.sendPins(f.paseo, "a1", "c1", "  Only this one  ");
    assert.equal(f.log.sent[0].opts.activeTurnBehavior, "steer");
    assert.match(f.log.sent[0].text, /^Only this one\n/);
    assert.equal(f.log.appended[0].data.text, "Only this one");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("sendPins without a readable picture still sends every note, with the file named", async () => {
  const cwd = await folder({ "c1-after.png": Buffer.from("this is not a png") });
  try {
    const f = fakePaseo({ cwd, metadata: { [C.VISUAL_PINS_META]: { c1: [pin("a", "after", 0.5, 0.5, { text: "Move it" }), pin("b", "live", 0.1, 0.1)] } } });
    await V.sendPins(f.paseo, "a1", "c1");
    const { text, opts } = f.log.sent[0];
    // The unreadable PNG goes as it is; the missing live frame is described but not attached.
    assert.equal(opts.images.length, 1);
    assert.match(text, /\.faro\/shots\/c1-after\.png, \.faro\/shots\/c1-live\.png/);
    assert.match(text, /Pin 2 on Live/);
    assert.equal(f.log.appended[0].data.frames.find((fr) => fr.frame === "live").file, null);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("sendPins with nothing to send says so, and a failed send keeps the pins", async () => {
  const f = fakePaseo({ cwd: "/x" });
  await assert.rejects(() => V.sendPins(f.paseo, "a1", "c1"), /No pins/);
  const cwd = await folder({});
  try {
    const g = fakePaseo({ cwd, metadata: { [C.VISUAL_PINS_META]: { c1: [pin("a", "after", 0.5, 0.5)] } } });
    g.log.failSend = true;
    await assert.rejects(() => V.sendPins(g.paseo, "a1", "c1"), /boom/);
    assert.equal(g.agent.metadata[C.VISUAL_PINS_META].c1.length, 1);
    assert.equal(g.log.appended.length, 0);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("a fresh screenshot says why it can't be taken when the repo has no preview command", async () => {
  const cwd = await folder({});
  try {
    const f = fakePaseo({ cwd });
    const out = await new V.Visual().fresh(f.paseo, "a1", "c1");
    assert.equal(out.file, null);
    assert.match(out.error, /No preview command/);
    assert.equal(f.agent.metadata[C.VISUAL_LIVE_META], undefined);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("readLive and cardPins read what the card stored, and shrug at anything else", () => {
  assert.deepEqual(P.readLive({ c1: { file: "c1-live.png", at: 5 } }, "c1"), { file: "c1-live.png", at: 5 });
  assert.equal(P.readLive({ c1: { file: "../x.png", at: 5 } }, "c1"), null);
  assert.equal(P.readLive({ c1: { file: "c1-live.png" } }, "c1"), null);
  assert.equal(P.readLive(null, "c1"), null);
  assert.deepEqual(P.cardPins({ c1: [pin("a", "after", 0.1, 0.1)] }, "c1").map((p) => p.id), ["a"]);
  assert.deepEqual(P.cardPins("junk", "c1"), []);
});

test("rejecting a card with pins sends the pins, marked, instead of a bare note; without pins it sends the note as before", async () => {
  const cwd = await folder({ "c1-after.png": png(80, 50, [9, 9, 9]) });
  try {
    const f = fakePaseo({ cwd, metadata: { [C.VISUAL_PINS_META]: { c1: [pin("a", "after", 0.5, 0.5, { text: "Centre this" })] } } });
    assert.equal(await V.visualVerdict(f.paseo, "a1", "c1", "reject", "Too cramped"), "Sent back to the agent.");
    assert.equal(f.log.sent.length, 1);
    assert.match(f.log.sent[0].text, /^The UI change doesn't look right: Too cramped\n/);
    assert.match(f.log.sent[0].text, /Pin 1 on After[^\n]*:\n {2}Centre this/);
    assert.equal(f.log.sent[0].opts.images.length, 1);
    assert.equal(f.agent.metadata["faro.visual"].c1, "reject");
    assert.equal(f.log.appended.length, 1);

    const g = fakePaseo({ cwd });
    assert.equal(await V.visualVerdict(g.paseo, "a1", "c9", "reject", "Wrong colour"), "Sent back to the agent.");
    assert.match(g.log.sent[0].text, /screenshots \.faro\/shots\/c9-before\.png and -after\.png/);
    assert.match(g.log.sent[0].text, /Wrong colour/);
    assert.equal(g.log.sent[0].opts, undefined);
    assert.equal(await V.visualVerdict(g.paseo, "a1", "c9", "approve"), "Approved.");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
