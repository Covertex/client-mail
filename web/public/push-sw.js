// New-mail notifications (loaded into the app's service worker).
self.addEventListener("push", (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { title: "Mail nou", body: event.data ? event.data.text() : "" }; }
  // Tell open app windows so the list and unread counts update at once.
  self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => cs.forEach((c) => c.postMessage({ type: "new-mail" })));
  event.waitUntil(self.registration.showNotification(d.title || "Mail nou", {
    body: d.body || "", tag: d.tag, renotify: true, icon: "/icon.svg", badge: "/icon.svg", data: { url: "/" },
  }));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (all.length) return all[0].focus();
    return self.clients.openWindow("/");
  })());
});
