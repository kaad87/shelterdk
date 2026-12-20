import { readFileSync } from "fs";
import path from "path";
import { describe, expect, it, vi } from "vitest";
import {
  INDEXNOW_KEY,
  erProduktionsHost,
  indexNowUrls,
  submitIndexNow,
} from "@/lib/indexnow";

describe("indexNowUrls", () => {
  it("goer stier absolutte og fjerner query, dubletter og moenstre", () => {
    expect(
      indexNowUrls([
        "/",
        "/nye",
        "/nye?x=1",
        "/danmark/[region]",
        "https://shelterdk.dk/bedste/sovepose",
        "https://www.shelterdk.dk/fakta",
        "https://example.com/x",
        "",
      ])
    ).toEqual([
      "https://shelterdk.dk/",
      "https://shelterdk.dk/nye",
      "https://shelterdk.dk/bedste/sovepose",
      "https://shelterdk.dk/fakta",
    ]);
  });
});

describe("submitIndexNow", () => {
  it("sender host, noegle og URL'er i een POST", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 202 }));
    const res = await submitIndexNow(["/nye", "/"], fetchMock as unknown as typeof fetch);
    expect(res).toEqual({ sendt: 2, status: 202 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.indexnow.org/indexnow");
    expect(JSON.parse(init.body)).toEqual({
      host: "shelterdk.dk",
      key: INDEXNOW_KEY,
      keyLocation: `https://shelterdk.dk/${INDEXNOW_KEY}.txt`,
      urlList: ["https://shelterdk.dk/nye", "https://shelterdk.dk/"],
    });
  });

  it("kaster aldrig, heller ikke ved netvaerksfejl eller afvisning", async () => {
    const netfejl = vi.fn().mockRejectedValue(new Error("ECONNRESET"));
    expect(await submitIndexNow(["/"], netfejl as unknown as typeof fetch)).toEqual({
      sendt: 0,
      fejl: "ECONNRESET",
    });
    const afvist = vi.fn().mockResolvedValue(new Response(null, { status: 403 }));
    expect(await submitIndexNow(["/"], afvist as unknown as typeof fetch)).toEqual({
      sendt: 0,
      fejl: "HTTP 403",
    });
  });

  it("kalder ikke API'et uden konkrete sider", async () => {
    const fetchMock = vi.fn();
    const res = await submitIndexNow(["/danmark/[region]"], fetchMock as unknown as typeof fetch);
    expect(res.sendt).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("erProduktionsHost", () => {
  it("kun shelterdk.dk, ikke localhost eller deploy-previews", () => {
    expect(erProduktionsHost("shelterdk.dk")).toBe(true);
    expect(erProduktionsHost("www.shelterdk.dk")).toBe(true);
    expect(erProduktionsHost("localhost:3000")).toBe(false);
    expect(erProduktionsHost("deploy-preview-1--shelterdk.netlify.app")).toBe(false);
    expect(erProduktionsHost(null)).toBe(false);
  });
});

describe("noeglefilen", () => {
  it("ligger i public/ med noeglen som eneste indhold", () => {
    const fil = path.join(__dirname, "..", "..", "public", `${INDEXNOW_KEY}.txt`);
    expect(readFileSync(fil, "utf8").trim()).toBe(INDEXNOW_KEY);
  });

  it("sitemap-scriptet bruger samme noegle", () => {
    const script = readFileSync(path.join(__dirname, "..", "..", "scripts", "indexnow-sitemap.mjs"), "utf8");
    expect(script).toContain(`const KEY = "${INDEXNOW_KEY}"`);
  });
});
