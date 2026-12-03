// Einrichtungs-Screens (Einrichtung.dc.html, 3A–3C): ein Schritt, eine Anweisung, daneben der QR-Code.
// Der QR-Code enthält alles Nötige (WLAN-Passwort bzw. Portal-Adresse); daneben steht es zum Abtippen auch als Text.
import { esc, icon } from "./util.js";
import { hold } from "./settings.js";

const STEPS = ["Hotspot", "WLAN", "Admin"];

function renderSteps(current) {
  return `
    <div class="su-steps">${STEPS.map((label, i) => `
      <div class="su-step${i <= current ? " on" : ""}">
        <div class="su-step-bar"></div>
        <div class="su-step-text"><span class="su-step-n">0${i + 1}</span><span class="su-step-label">${label}</span></div>
      </div>`).join("")}
    </div>`;
}

const qrImage = src => `<div class="su-qr"><img src="${src}" alt=""></div>`;

function renderScreen({ step, title, value, note, side = "", foot = "" }) {
  return `
    <section class="setup">
      ${renderSteps(step)}
      <div class="su-body">
        <div class="su-text">
          <div class="su-kicker">SCHRITT ${step + 1} VON 3</div>
          <div class="su-title">${esc(title)}</div>
          ${[].concat(value ?? []).filter(Boolean).map(v => `<div class="su-value">${esc(v)}</div>`).join("")}
          ${note ? `<div class="su-note">${esc(note)}</div>` : ""}
        </div>
        ${side}
      </div>
      ${foot ? `<div class="su-foot">${foot}</div>` : ""}
    </section>`;
}

// Ausweg in jedem Schritt, gegen Versehen per 2 s Halten wie in den Einstellungen.
const exits = f => [
  f.setup === "SETUP_ADMIN" ? hold("wifi-reset", "WLAN ändern") : hold("reboot", "Neu starten"),
  f.restorable && hold("wifi-restore", "Altes WLAN"),
  hold("factory", "Werkseinstellung", { warn: true })
].filter(Boolean).join("");

// f: Momentaufnahme des Daemons. done: 3C nach erfolgreicher Einrichtung, bevor der Plan erscheint.
// notice: Fehlermeldung der letzten Halten-Aktion.
export function renderSetup(f, done, notice) {
  if (done) {
    return renderScreen({ step: 2, title: "Alles bereit.", value: "Plan wird geladen …", side: `<div class="su-done">${icon("circle-check")}</div>` });
  }
  if (f.connecting) {
    return renderScreen({ step: 1, title: `Verbinde mit ${f.connectingTo ?? "dem WLAN"} …`, value: "Das kann bis zu 2 Minuten dauern." });
  }
  const foot = exits(f) + (notice ? `<div class="su-note">${esc(notice)}</div>` : "");
  // Nach einem Fehler ist der Hotspot 30 s lang zu, dann öffnet er wieder (3A mit Hinweis).
  if (f.error && !f.hotspot) {
    return renderScreen({ step: 1, title: "Das hat nicht geklappt.", value: f.error.message, note: "Das WLAN des Rahmens ist gleich wieder da.", foot });
  }
  if (f.setup === "SETUP_ADMIN") {
    const url = f.adminUrl?.replace(/^https?:\/\//, "");
    return renderScreen({
      step: 2,
      title: "Öffne den Admin-Bereich und lege ein Passwort fest",
      value: url,
      note: f.adminCode ? `Ohne QR-Code: Adresse öffnen und Code ${f.adminCode} eingeben.` : null,
      side: f.adminCode ? qrImage(`/api/setup/qr/admin.svg?c=${f.adminCode}`) : "",
      foot
    });
  }
  if (f.setup === "SETUP_ACCOUNT") {
    return renderScreen({
      step: 1,
      title: "Trage im Portal dein WLAN ein",
      value: f.portalUrl ? f.portalUrl.replace(/^https?:\/\//, "") : null,
      // Zugangsdaten auch hier: Schließt jemand das Portal, verlässt das iPhone den Hotspot, und der QR-Code daneben
      // (nur die Portal-Adresse) hilft ohne Passwort nicht mehr weiter.
      note: ["Hat sich das Portal nicht geöffnet? QR-Code scannen.",
        f.hotspot && `Handy nicht mehr im WLAN ${f.hotspot.ssid}? Passwort: ${f.hotspot.password}`].filter(Boolean).join(" "),
      side: qrImage("/api/setup/qr/portal.svg"),
      foot
    });
  }
  return renderScreen({
    step: 0,
    title: "Verbinde dein Handy mit dem WLAN",
    // Passwort auch als Text: Der WLAN-QR-Code klappt nicht mit jedem Handy.
    value: f.hotspot ? [f.hotspot.ssid, `Passwort: ${f.hotspot.password}`] : null,
    note: [f.error && `Letzter Versuch: ${f.error.message}`,
      f.portalUrl && `Öffnet sich nichts? Im Browser ${f.portalUrl.replace(/^https?:\/\//, "")} öffnen.`].filter(Boolean).join(" "),
    // Passwort in der URL: Sonst zeigt Chromium nach einem neuen Hotspot (gleiche SSID) das alte Bild weiter.
    side: f.hotspot ? qrImage(`/api/setup/qr/wifi.svg?ssid=${encodeURIComponent(f.hotspot.ssid)}&p=${encodeURIComponent(f.hotspot.password)}`) : "",
    foot
  });
}
