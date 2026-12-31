const ORIGIN = "https://brankas-lu-7q2x.deed.page";

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const target = new URL(ORIGIN);
    target.pathname = url.pathname;
    target.search = url.search;

    const res = await fetch(new Request(target, request), { redirect: "manual" });

    const headers = new Headers(res.headers);
    const loc = headers.get("Location");
    if (loc) headers.set("Location", loc.replace(ORIGIN, url.origin));

    return new Response(res.body, { status: res.status, headers });
  },
};