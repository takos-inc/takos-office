import { expect, test } from "bun:test";
import * as http from "node:http";
import {
  fetchWithPinnedAddresses,
  isFetchableImageHost,
  isPublicIpAddress,
  loadImageForExport,
  parseDataImageUrl,
} from "../lib/image-loader.ts";
import { exportPresentationToPdf } from "../lib/pdf-exporter.ts";

test("parseDataImageUrl accepts supported base64 image data URLs", () => {
  const url =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=";
  const parsed = parseDataImageUrl(url);
  expect(parsed?.format).toBe("PNG");
  expect(parsed?.dataUrl).toBe(url);
});

test("parseDataImageUrl rejects non-image / malformed data URLs", () => {
  expect(parseDataImageUrl("https://example.com/a.png")).toBeNull();
  expect(parseDataImageUrl("data:text/plain;base64,aGk=")).toBeNull();
  expect(parseDataImageUrl("data:image/svg+xml;base64,PHN2Zz4=")).toBeNull();
});

test("isFetchableImageHost blocks SSRF targets", () => {
  for (
    const blocked of [
      "http://localhost/a.png",
      "http://127.0.0.1/a.png",
      "http://10.0.0.5/a.png",
      "http://192.168.1.10/a.png",
      "http://172.16.4.4/a.png",
      "http://169.254.169.254/latest/meta-data",
      "http://[::1]/a.png",
      "http://service.internal/a.png",
    ]
  ) {
    expect(isFetchableImageHost(blocked)).toBe(false);
  }
});

test("isFetchableImageHost allows public hosts", () => {
  expect(isFetchableImageHost("https://example.com/a.png")).toBe(true);
  expect(isFetchableImageHost("https://cdn.example.org/x/y.jpg")).toBe(true);
  expect(isFetchableImageHost("http://8.8.8.8/a.png")).toBe(true);
});

test("isFetchableImageHost blocks IPv4-mapped/embedded IPv6 SSRF targets", () => {
  for (
    const blocked of [
      "http://[::ffff:127.0.0.1]/a.png", // mapped loopback
      "http://[::ffff:7f00:1]/a.png", // mapped loopback (hex form)
      "http://[::ffff:169.254.169.254]/latest/meta-data", // mapped metadata
      "http://[::ffff:10.0.0.5]/a.png", // mapped RFC1918
      "http://[::ffff:192.168.1.10]/a.png",
      "http://[::]/a.png", // unspecified
      "http://[fe80::1]/a.png", // link-local
      "http://[fc00::1]/a.png", // unique-local
      "http://[fd12:3456::1]/a.png", // unique-local
      "http://[ff02::1]/a.png", // multicast
      "http://[::127.0.0.1]/a.png", // deprecated v4-compatible loopback
    ]
  ) {
    expect(isFetchableImageHost(blocked)).toBe(false);
  }
});

test("isFetchableImageHost still allows public IPv6 (incl. mapped public v4)", () => {
  expect(isFetchableImageHost("http://[2606:4700::1]/a.png")).toBe(true);
  expect(isFetchableImageHost("http://[::ffff:8.8.8.8]/a.png")).toBe(true);
});

test("loadImageForExport returns the inline image without fetching", async () => {
  const url =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=";
  let called = false;
  const noFetch = () => {
    called = true;
    throw new Error("should not fetch for data URLs");
  };
  const loaded = await loadImageForExport(url, noFetch);
  expect(loaded?.dataUrl).toBe(url);
  expect(called).toBe(false);
});

test("loadImageForExport refuses to fetch a private host", async () => {
  let called = false;
  const noFetch = () => {
    called = true;
    throw new Error("should not fetch a blocked host");
  };
  const loaded = await loadImageForExport("http://10.1.2.3/a.png", noFetch);
  expect(loaded).toBeNull();
  expect(called).toBe(false);
});

test("loadImageForExport rejects non-image content types", async () => {
  const htmlFetch = () =>
    Promise.resolve(
      new Response("<html></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
  const loaded = await loadImageForExport(
    "https://example.com/page.html",
    htmlFetch,
  );
  expect(loaded).toBeNull();
});

test("loadImageForExport embeds a fetched image as a data URL", async () => {
  const pngBytes = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII="), char => char.charCodeAt(0));
  const okFetch = () =>
    Promise.resolve(
      new Response(pngBytes, {
        status: 200,
        headers: { "content-type": "image/png" },
      }),
    );
  const loaded = await loadImageForExport(
    "https://example.com/a.png",
    okFetch,
  );
  expect(loaded?.format).toBe("PNG");
  expect(loaded?.dataUrl.startsWith("data:image/png;base64,")).toBe(true);
});

test("loadImageForExport never issues the internal request on a redirect to a private host", async () => {
  const requested: string[] = [];
  const redirectingFetch = (input: string) => {
    requested.push(input);
    if (input === "https://example.com/a.png") {
      return Promise.resolve(
        new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data" },
        }),
      );
    }
    throw new Error("internal host must never be fetched");
  };
  const loaded = await loadImageForExport(
    "https://example.com/a.png",
    redirectingFetch,
  );
  expect(loaded).toBeNull();
  expect(requested).toEqual(["https://example.com/a.png"]);
});

test("loadImageForExport follows a redirect to another public host", async () => {
  const pngBytes = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII="), char => char.charCodeAt(0));
  const requested: string[] = [];
  const redirectingFetch = (input: string) => {
    requested.push(input);
    if (input === "https://example.com/a.png") {
      return Promise.resolve(
        new Response(null, {
          status: 301,
          headers: { location: "https://cdn.example.org/a.png" },
        }),
      );
    }
    return Promise.resolve(
      new Response(pngBytes, {
        status: 200,
        headers: { "content-type": "image/png" },
      }),
    );
  };
  const loaded = await loadImageForExport(
    "https://example.com/a.png",
    redirectingFetch,
  );
  expect(loaded?.format).toBe("PNG");
  expect(requested).toEqual([
    "https://example.com/a.png",
    "https://cdn.example.org/a.png",
  ]);
});

test("loadImageForExport rejects a redirect loop exceeding the hop cap", async () => {
  let count = 0;
  const loopingFetch = () => {
    count++;
    return Promise.resolve(
      new Response(null, {
        status: 302,
        headers: { location: `https://example.com/hop-${count}.png` },
      }),
    );
  };
  const loaded = await loadImageForExport(
    "https://example.com/start.png",
    loopingFetch,
  );
  expect(loaded).toBeNull();
  // Initial request + at most MAX_REDIRECTS (5) follow-ups.
  expect(count).toBeLessThanOrEqual(6);
});

test("loadImageForExport rejects a redirect with no Location header", async () => {
  const noLocationFetch = () =>
    Promise.resolve(new Response(null, { status: 302 }));
  const loaded = await loadImageForExport(
    "https://example.com/a.png",
    noLocationFetch,
  );
  expect(loaded).toBeNull();
});

test("isFetchableImageHost blocks trailing-dot FQDNs, single-label internal hosts, and credentialed/non-global URLs", () => {
  for (
    const blocked of [
      "http://localhost./a.png",
      "http://LOCALHOST./a.png",
      "http://sub.localhost./a.png",
      "http://service.internal./a.png",
      "http://metadata.google.internal./a.png",
      "http://printer.local./a.png",
      "http://host.localdomain./a.png",
      "http://router.home.arpa./a.png",
      "http://redis/a.png",
      "http://metadata/a.png",
      "http://internal-api/a.png",
      "http://db./a.png",
      "http://localhost../a.png",
      "http://example.com../a.png",
      "http://.example.com/a.png",
      "http://user:pass@example.com/a.png",
      "http://192.0.2.1/a.png",
      "http://198.18.0.1/a.png",
      "http://198.51.100.1/a.png",
      "http://203.0.113.1/a.png",
    ]
  ) {
    expect(isFetchableImageHost(blocked)).toBe(false);
  }
  expect(isFetchableImageHost("https://example.com./a.png")).toBe(true);
});

test("isFetchableImageHost and isPublicIpAddress block IPv6 NAT64, SIIT, 6to4, Teredo, and RFC 6890 non-global ranges", () => {
  for (
    const [url, ip] of [
      ["http://[64:ff9b::127.0.0.1]/a.png", "64:ff9b::127.0.0.1"],
      ["http://[64:ff9b::7f00:1]/a.png", "64:ff9b::7f00:1"],
      ["http://[64:ff9b::169.254.169.254]/a.png", "64:ff9b::169.254.169.254"],
      ["http://[64:ff9b:1::10.0.0.1]/a.png", "64:ff9b:1::10.0.0.1"],
      ["http://[::ffff:0:127.0.0.1]/a.png", "::ffff:0:127.0.0.1"],
      ["http://[::ffff:0:169.254.169.254]/a.png", "::ffff:0:169.254.169.254"],
      ["http://[::ffff:192.0.2.1]/a.png", "::ffff:192.0.2.1"],
      ["http://[2002:7f00:1::1]/a.png", "2002:7f00:1::1"],
      ["http://[2001::1]/a.png", "2001::1"],
      ["http://[2001:db8::1]/a.png", "2001:db8::1"],
      ["http://[3fff::1]/a.png", "3fff::1"],
      ["http://[100::1]/a.png", "100::1"],
      ["http://[fec0::1]/a.png", "fec0::1"],
    ] as const
  ) {
    expect(isFetchableImageHost(url)).toBe(false);
    expect(isPublicIpAddress(ip)).toBe(false);
  }
  expect(isPublicIpAddress("8.8.8.8")).toBe(true);
  expect(isPublicIpAddress("2606:4700::1")).toBe(true);
  expect(isPublicIpAddress("::ffff:8.8.8.8")).toBe(true);
  expect(isPublicIpAddress("127.0.0.1")).toBe(false);
  expect(isPublicIpAddress("169.254.169.254")).toBe(false);
});

test("loadImageForExport rejects hosts whose DNS resolves to private, NAT64/SIIT, mixed, or empty IPs", async () => {
  const pngBytes = Uint8Array.from(
    atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII="),
    (char) => char.charCodeAt(0),
  );
  const badResolutions = [
    [{ address: "127.0.0.1", family: 4 as const }],
    [{ address: "169.254.169.254", family: 4 as const }],
    [{ address: "10.0.0.5", family: 4 as const }],
    [{ address: "::1", family: 6 as const }],
    [{ address: "64:ff9b::127.0.0.1", family: 6 as const }],
    [{ address: "::ffff:0:127.0.0.1", family: 6 as const }],
    [
      { address: "93.184.216.34", family: 4 as const },
      { address: "10.0.0.1", family: 4 as const },
    ],
    [],
  ];

  for (const resolved of badResolutions) {
    let fetched = false;
    const result = await loadImageForExport(
      "https://rebind.example.com/a.png",
      async () => {
        fetched = true;
        return new Response(pngBytes, { headers: { "content-type": "image/png" } });
      },
      undefined,
      async () => resolved,
    );
    expect(result).toBeNull();
    expect(fetched).toBe(false);
  }

  let fetchedOnDnsError = false;
  const errored = await loadImageForExport(
    "https://nxdomain.example.com/a.png",
    async () => {
      fetchedOnDnsError = true;
      return new Response(pngBytes, { headers: { "content-type": "image/png" } });
    },
    undefined,
    async () => {
      throw new Error("ENOTFOUND");
    },
  );
  expect(errored).toBeNull();
  expect(fetchedOnDnsError).toBe(false);

  // Positive control: public resolved IP still loads cleanly.
  const ok = await loadImageForExport(
    "https://public.example.com/a.png",
    async () =>
      new Response(pngBytes, { headers: { "content-type": "image/png" } }),
    undefined,
    async () => [{ address: "93.184.216.34", family: 4 }],
  );
  expect(ok?.format).toBe("PNG");
});

test("loadImageForExport blocks redirects to trailing-dot, single-label, NAT64, and private-DNS targets", async () => {
  const pngBytes = Uint8Array.from(
    atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII="),
    (char) => char.charCodeAt(0),
  );
  for (
    const redirectLocation of [
      "http://localhost./secret.png",
      "http://redis/secret.png",
      "http://service.internal./secret.png",
      "http://[64:ff9b::127.0.0.1]/secret.png",
      "http://[::ffff:0:169.254.169.254]/secret.png",
      "https://private-dns.example.org/secret.png",
    ]
  ) {
    const requested: string[] = [];
    const loaded = await loadImageForExport(
      "https://public.example.com/start.png",
      async (input) => {
        requested.push(input);
        if (input === "https://public.example.com/start.png") {
          return new Response(null, {
            status: 302,
            headers: { location: redirectLocation },
          });
        }
        return new Response(pngBytes, {
          headers: { "content-type": "image/png" },
        });
      },
      undefined,
      async (hostname) =>
        hostname === "private-dns.example.org"
          ? [{ address: "127.0.0.1", family: 4 }]
          : [{ address: "93.184.216.34", family: 4 }],
    );
    expect(loaded).toBeNull();
    expect(requested).toEqual(["https://public.example.com/start.png"]);
  }
});

test("pinned Node/Bun transport blocks private DNS resolution and pins validated IPs without re-querying DNS", async () => {
  const pngBytes = Uint8Array.from(
    atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII="),
    (char) => char.charCodeAt(0),
  );
  let serverHits = 0;
  let observedHost = "";
  const server = http.createServer((req, res) => {
    serverHits += 1;
    observedHost = req.headers.host ?? "";
    res.writeHead(200, { "content-type": "image/png" });
    res.end(pngBytes);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;

  try {
    // End-to-end native loadImageForExport must reject private DNS before connecting.
    const blocked = await loadImageForExport(
      `http://rebind.example.com:${port}/secret.png`,
      fetch,
      undefined,
      async () => [{ address: "127.0.0.1", family: 4 }],
    );
    expect(blocked).toBeNull();
    expect(serverHits).toBe(0);

    // End-to-end PDF export blocks trailing-dot/single-label/NAT64/SIIT URLs
    // while still embedding valid inline raster data URLs.
    const inlinePng =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=";
    const pdf = await exportPresentationToPdf({
      id: "ssrf-pdf",
      title: "SSRF Guard",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      slides: [
        {
          id: "s1",
          background: "#ffffff",
          elements: [
            { id: "e1", type: "image", x: 0, y: 0, width: 10, height: 10, rotation: 0, imageUrl: `http://localhost.:${port}/a.png` },
            { id: "e2", type: "image", x: 10, y: 0, width: 10, height: 10, rotation: 0, imageUrl: `http://[64:ff9b::127.0.0.1]:${port}/b.png` },
            { id: "e3", type: "image", x: 20, y: 0, width: 10, height: 10, rotation: 0, imageUrl: `http://[::ffff:0:127.0.0.1]:${port}/c.png` },
            { id: "e4", type: "image", x: 30, y: 0, width: 10, height: 10, rotation: 0, imageUrl: "http://redis/d.png" },
            { id: "e5", type: "image", x: 40, y: 0, width: 10, height: 10, rotation: 0, imageUrl: inlinePng },
          ],
        },
      ],
    });
    expect(serverHits).toBe(0);
    expect(new TextDecoder("latin1").decode(pdf)).toContain("/Subtype /Image");

    // Positive control on pinned transport: connects directly to pinned IP for
    // an unresolvable hostname and preserves the Host header.
    const ac = new AbortController();
    const pinnedRes = await fetchWithPinnedAddresses(
      new URL(`http://pinned.example.invalid:${port}/ok.png`),
      {
        normalizedHost: "pinned.example.invalid",
        isIpLiteral: false,
        addresses: [{ address: "127.0.0.1", family: 4 }],
      },
      ac.signal,
    );
    expect(pinnedRes.status).toBe(200);
    expect(new Uint8Array(await pinnedRes.arrayBuffer())).toEqual(pngBytes);
    expect(serverHits).toBe(1);
    expect(observedHost).toBe(`pinned.example.invalid:${port}`);
  } finally {
    server.close();
  }
});
