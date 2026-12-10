"use strict";
// Theme: L (light), D (dark), A (auto: dark from sunset to sunrise).
// Loaded in <head> so the right theme is applied before the page paints.
(function (T20) {
  const MODE_KEY = "t20-theme-v1";   // "light" | "dark" | "auto" (missing = light)
  const GEO_KEY = "t20-geo-v1";      // {"lat":..,"lon":..} rounded, stored only on this phone
  const MODES = ["light", "dark", "auto"];
  const FALLBACK = {rise: 7, set: 19}; // hours, used in auto mode until a location is known
  const rad = Math.PI / 180;

  function read(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  }
  function write(key, value) {
    try { localStorage.setItem(key, value); return true; } catch { return false; }
  }

  function getMode() {
    const mode = read(MODE_KEY);
    return MODES.includes(mode) ? mode : "light";
  }

  function getCoords() {
    try {
      const c = JSON.parse(read(GEO_KEY));
      if (c && Number.isFinite(c.lat) && Number.isFinite(c.lon)) return c;
    } catch {}
    return null;
  }

  function saveCoords(lat, lon) {
    write(GEO_KEY, JSON.stringify({lat: Math.round(lat * 100) / 100, lon: Math.round(lon * 100) / 100}));
  }

  // Sunrise and sunset for the local calendar day of `date` (standard sunrise equation).
  // Returns {rise: Date, set: Date}, or {polar: "day"|"night"} when the sun does not cross the horizon.
  function sunTimes(date, lat, lon) {
    const noonUtc = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), 12);
    const julian = noonUtc / 86400000 + 2440587.5;
    const n = Math.round(julian - 2451545 - 0.0009 + lon / 360);
    const jStar = n + 0.0009 - lon / 360;
    const m = ((357.5291 + 0.98560028 * jStar) % 360 + 360) % 360;
    const c = 1.9148 * Math.sin(m * rad) + 0.02 * Math.sin(2 * m * rad) + 0.0003 * Math.sin(3 * m * rad);
    const l = (m + c + 180 + 102.9372) % 360;
    const transit = 2451545 + jStar + 0.0053 * Math.sin(m * rad) - 0.0069 * Math.sin(2 * l * rad);
    const sinDec = Math.sin(l * rad) * Math.sin(23.4397 * rad);
    const cosDec = Math.cos(Math.asin(sinDec));
    const cosH = (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * sinDec) / (Math.cos(lat * rad) * cosDec);
    if (cosH > 1) return {polar: "night"};
    if (cosH < -1) return {polar: "day"};
    const h = Math.acos(cosH) / rad / 360;
    const toDate = (j) => new Date((j - 2440587.5) * 86400000);
    return {rise: toDate(transit - h), set: toDate(transit + h)};
  }

  function isDarkAt(now, coords) {
    if (!coords) {
      const hour = now.getHours() + now.getMinutes() / 60;
      return hour < FALLBACK.rise || hour >= FALLBACK.set;
    }
    const sun = sunTimes(now, coords.lat, coords.lon);
    if (sun.polar) return sun.polar === "night";
    return now < sun.rise || now >= sun.set;
  }

  function resolve(mode = getMode(), now = new Date(), coords = getCoords()) {
    if (mode === "auto") return isDarkAt(now, coords) ? "dark" : "light";
    return mode;
  }

  // Sets data-theme and the status-bar colour; returns "dark" or "light".
  function apply() {
    const theme = resolve();
    document.documentElement.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = theme === "dark" ? "#0b130f" : "#173a2e";
    return theme;
  }

  function setMode(mode) {
    write(MODE_KEY, mode);
    return apply();
  }

  T20.theme = {MODES, getMode, setMode, getCoords, saveCoords, sunTimes, isDarkAt, resolve, apply};
  apply();
})(window.T20 = window.T20 || {});
