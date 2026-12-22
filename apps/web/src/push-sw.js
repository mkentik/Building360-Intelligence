/* global self */
/* Building360 Connect: the push part of the service worker. It runs when the app is closed. Loaded by sw.js (importScripts). */
/* The text comes encrypted from the server. It is generic, unless this person turned previews on. */
const goodLink = (u) => typeof u === "string" && u.startsWith("./#go?") && u.length < 1000;
/*
 * One after the other: showing a notification and reading the list. Chromium removes a notification from its list when the list is
 * read while it is being shown; it stays on the screen, but it cannot be found again. A job that hangs holds the next one up for 1.5 s at most.
 */
let line = Promise.resolve();
const inOrder = (job) => {
  const run = Promise.race([line, new Promise((r) => setTimeout(r, 1500))]).then(job);
  line = run.catch(() => undefined);
  return run;
};
self.addEventListener("message", (event) => {
  const keep = event.data && event.data.b360tidy;
  if (!Array.isArray(keep)) return;
  event.waitUntil(inOrder(async () => {
    for (const n of await self.registration.getNotifications()) { const id = /^n([0-9]+)$/.exec(n.tag); if (id && !keep.includes(Number(id[1]))) n.close(); }
  }).catch(() => undefined).then(() => { if (event.ports[0]) event.ports[0].postMessage("done"); }));
});
self.addEventListener("push", (event) => {
  let p = {};
  try { p = event.data ? event.data.json() : {}; } catch { p = {}; }
  const title = typeof p.title === "string" && p.title ? p.title : "Building360";
  const show = inOrder(() => self.registration.showNotification(title, {
    body: typeof p.body === "string" ? p.body : "", tag: typeof p.tag === "string" ? p.tag : "b360", icon: "icon-192.png", badge: "badge.png",
    requireInteraction: p.urgent === true, data: { url: goodLink(p.url) ? p.url : "./" },
  }));
  // Delivery report. The address carries one random id. A failure does not matter for the notification.
  const ack = typeof p.ack === "string" && /^https:\/\/[a-z0-9.-]+\/functions\/v1\/connect-push\?ack=[0-9a-f-]{36}$/.test(p.ack)
    ? fetch(p.ack, { method: "POST", credentials: "omit", referrerPolicy: "no-referrer" }).catch(() => undefined) : Promise.resolve();
  event.waitUntil(Promise.all([show, ack]));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = event.notification.data && goodLink(event.notification.data.url) ? event.notification.data.url : "./";
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const w = open.find((c) => c.visibilityState === "visible") || open[0];
    if (w) { w.postMessage({ b360go: url }); await w.focus(); return; }
    await self.clients.openWindow(new URL(url, self.registration.scope).href);
  })());
});
