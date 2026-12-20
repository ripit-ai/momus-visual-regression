// tests/capture/flatten.integration.test.ts
import { test, expect, beforeAll, afterAll } from "bun:test";
import { PNG } from "pngjs";
import type { Page } from "playwright-core";
import { launchBrowser } from "../../src/capture/browser";
import { capture, flattenTransforms, type StabilizeOptions } from "../../src/capture/screenshot";
import { launchable, TEST_ENGINES } from "../helpers/engines";

const installed = await launchable("chromium");
const maybe = installed ? test : test.skip;

const STAB: StabilizeOptions = {
  waitUntil: "load", settleMs: 0, timeoutMs: 10000, disableAnimations: true, mask: [], remove: [],
};

// Red until something writes a 2D matrix into the element's style attribute.
// Only the screenshot's own pixels say whether capture() did.
const SWATCH = `<style>body{margin:0} #s{width:50px;height:50px;background:#f00;transform:translateZ(0)}
  #s[style*="matrix("]{background:#0f0}</style><div id="s"></div>`;

let server: ReturnType<typeof Bun.serve>;
// One browser per file: launching is the slow part.
let browser: Awaited<ReturnType<typeof launchBrowser>>;
beforeAll(async () => {
  server = Bun.serve({
    port: 0,
    fetch: () => new Response(`<!doctype html><html><body>${SWATCH}</body></html>`, { headers: { "content-type": "text/html" } }),
  });
  if (installed) browser = await launchBrowser();
});
afterAll(async () => {
  await browser?.close();
  await server.stop(true);
});

async function withPage<T>(html: string, fn: (page: Page) => Promise<T>): Promise<T> {
  const context = await browser.newContext({ viewport: { width: 375, height: 900 } });
  try {
    const page = await context.newPage();
    await page.setContent(`<!doctype html><html><body style="margin:0">${html}</body></html>`);
    return await fn(page);
  } finally {
    await context.close();
  }
}

/** Each element's inline transform, computed transform and box, by id. */
const read = (page: Page) => page.evaluate(() => Object.fromEntries(
  Array.from(document.querySelectorAll<HTMLElement>("[id]")).map((el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return [el.id, { inline: el.style.transform, computed: getComputedStyle(el).transform, box: [x, y, width, height] }];
  })));

maybe("flattenTransforms writes a 3D transform that computes to a flat one as that 2D matrix", async () => {
  await withPage(`<style>
      #z{transform:translateZ(0)} #pct{width:200px;transform:translate3d(-50%,0,0)} #turn{transform:rotateX(0deg) scale(2)}
      #strong{transform:translate3d(10px,0,0) !important}
    </style><div id="z">a</div><div id="pct">b</div><div id="turn">c</div><div id="strong">d</div>`, async (page) => {
    const before = await read(page);
    await flattenTransforms(page);
    const after = await read(page);
    expect(after.z!.inline).toBe("matrix(1, 0, 0, 1, 0, 0)");
    expect(after.pct!.inline).toBe("matrix(1, 0, 0, 1, -100, 0)");
    expect(after.turn!.inline).toBe("matrix(2, 0, 0, 2, 0, 0)");
    // The site's own !important would otherwise win over the inline style.
    expect(after.strong!.inline).toBe("matrix(1, 0, 0, 1, 10, 0)");
    for (const id of Object.keys(before)) {
      expect(after[id]!.computed).toBe(before[id]!.computed);
      expect(after[id]!.box).toEqual(before[id]!.box);
    }
  });
});

maybe("flattenTransforms leaves 2D, really 3D and untransformed elements alone", async () => {
  await withPage(`<style>#flat{transform:translateX(5px)} #deep{transform:rotateY(45deg)} #far{transform:translateZ(40px)}</style>
    <div id="flat">a</div><div id="deep">b</div><div id="far">c</div><div id="plain">d</div>`, async (page) => {
    const before = await read(page);
    await flattenTransforms(page);
    const after = await read(page);
    expect(after).toEqual(before);
    expect(Object.values(after).map((e) => e.inline)).toEqual(["", "", "", ""]);
  });
});

maybe("flattenTransforms reaches open shadow roots", async () => {
  await withPage(`<x-card></x-card>`, async (page) => {
    await page.evaluate(() => {
      document.querySelector("x-card")!.attachShadow({ mode: "open" }).innerHTML =
        `<style>button{transform:translateZ(0)}</style><button>go</button>`;
    });
    await flattenTransforms(page);
    expect(await page.evaluate(() =>
      document.querySelector("x-card")!.shadowRoot!.querySelector("button")!.style.transform)).toBe("matrix(1, 0, 0, 1, 0, 0)");
  });
});

maybe("flattenTransforms doesn't start the element's own transition", async () => {
  // The rule's !important must lose too. Long enough to still be running when read.
  const css = "button{transition:all 60s !important;transform:translateZ(0)}";
  await withPage(`<style>${css}</style><button>a</button><x-card></x-card>`, async (page) => {
    await page.evaluate((css) => {
      document.querySelector("x-card")!.attachShadow({ mode: "open" }).innerHTML = `<style>${css}</style><button>b</button>`;
    }, css);
    await flattenTransforms(page);
    expect(await page.evaluate(() =>
      [document, document.querySelector("x-card")!.shadowRoot!].map((root) => {
        const el = root.querySelector("button")!;
        return [el.getAnimations().length, el.style.transform];
      }))).toEqual([[0, "matrix(1, 0, 0, 1, 0, 0)"], [0, "matrix(1, 0, 0, 1, 0, 0)"]]);
  });
});

maybe("flattenTransforms skips an element that can't have an inline style", async () => {
  await withPage(`<style>foo, #z{display:block;transform:translateZ(0)}</style>`, async (page) => {
    await page.evaluate(() => {
      document.body.append(document.createElementNS("urn:x", "foo"));
      document.body.insertAdjacentHTML("beforeend", `<div id="z">a</div>`);
    });
    await flattenTransforms(page);
    expect((await read(page)).z!.inline).toBe("matrix(1, 0, 0, 1, 0, 0)"); // the ones after it still are
  });
});

// The point of it: no layer of its own, so its text is drawn with the page's.
// #keep always has a layer; a tree without it was sent before the page was drawn.
maybe("flattenTransforms takes the element's compositing layer away", async () => {
  await withPage(`<style>#z{transform:translateZ(0);width:80px} #keep{will-change:transform}</style>
    <p>text</p><div id="z">Admission</div><div id="keep">control</div>`, async (page) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("DOM.enable");
    const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
    const backendId = async (selector: string) => {
      const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector });
      return (await cdp.send("DOM.describeNode", { nodeId })).node.backendNodeId;
    };
    const z = await backendId("#z"), keep = await backendId("#keep");
    let layered = new Set<number | undefined>();
    cdp.on("LayerTree.layerTreeDidChange", (e) => { if (e.layers) layered = new Set(e.layers.map((l) => l.backendNodeId)); });
    await cdp.send("LayerTree.enable");
    /** Whether #z has a layer, once the tree says what's expected or 5 s pass. */
    const hasLayer = async (expected: boolean) => {
      for (let i = 0; i < 50 && !(layered.has(keep) && layered.has(z) === expected); i++) {
        await page.screenshot(); // forces a frame
        await Bun.sleep(100);
      }
      expect(layered.has(keep)).toBe(true);
      return layered.has(z);
    };
    expect(await hasLayer(true)).toBe(true);
    await flattenTransforms(page);
    expect(await hasLayer(false)).toBe(false);
  });
});

const topLeft = (png: Uint8Array) => Array.from(PNG.sync.read(Buffer.from(png)).data.subarray(0, 3));
const url = () => `http://localhost:${server.port}/`;

maybe("capture flattens before the screenshot only when the setting is on", async () => {
  const off = await capture(browser, url(), 375, STAB);
  const on = await capture(browser, url(), 375, { ...STAB, flattenTransforms: true });
  expect(topLeft(off.png!)).toEqual([255, 0, 0]);
  expect(topLeft(on.png!)).toEqual([0, 255, 0]);
});

maybe("capture flattens for an element screenshot too", async () => {
  const res = await capture(browser, url(), 375, { ...STAB, flattenTransforms: true }, false, {},
    { recipe: { steps: [], capture: { element: "#s" } } });
  expect(res.error).toBeUndefined();
  expect(topLeft(res.png!)).toEqual([0, 255, 0]);
});

// Firefox has no CSS Typed OM to read the written transform from.
for (const engine of TEST_ENGINES.filter((e) => e !== "chromium")) {
  const can = await launchable(engine);
  (can ? test : test.skip)(`${engine}: a capture with flattenTransforms still succeeds`, async () => {
    const other = await launchBrowser(engine);
    try {
      const res = await capture(other, url(), 375, { ...STAB, flattenTransforms: true });
      expect(res.error).toBeUndefined();
      expect(res.ok).toBe(true);
    } finally {
      await other.close();
    }
  });
}
