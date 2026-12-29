"use client";

// Lo que la página /iul-v4 (funnel X6U) recoge sin preguntar. Nada de aquí puede frenar una pantalla.

declare global {
  interface Window {
    ecomfy?: {
      step?: (sessionId: string, step: string) => void;
      reject?: (sessionId: string, reason: string) => void;
    };
  }
}

export type X6uSession = { id: string; firstLoadAt: number; leadUrl: string; referrer: string };

const sessionKey = "x6u_session";
let memorySession: X6uSession | null = null; // por si sessionStorage está bloqueado

export function createUuid() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();

  // Navegadores viejos sin crypto.randomUUID.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

/** La sesión del funnel. Al recargar devuelve la misma, con la primera hora, URL y referrer. */
export function getX6uSession(): X6uSession {
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(sessionKey) || "null") as X6uSession | null;
    if (saved?.id) return (memorySession = saved);
  } catch {
    // Sigue con la copia en memoria.
  }

  if (!memorySession) {
    memorySession = {
      id: createUuid(),
      firstLoadAt: Date.now(),
      leadUrl: window.location.href,
      referrer: document.referrer,
    };
  }

  try {
    window.sessionStorage.setItem(sessionKey, JSON.stringify(memorySession));
  } catch {
    // Queda en memoria.
  }

  return memorySession;
}

/** Se llama solo cuando el servidor respondió que el lead quedó guardado. */
export function clearX6uSession() {
  memorySession = null;
  try {
    window.sessionStorage.removeItem(sessionKey);
  } catch {
    // Nada que borrar.
  }
}

/** El origen que guarda el medidor (public/e.js). */
export function getMeterOrigin() {
  try {
    return {
      e_o: JSON.parse(window.sessionStorage.getItem("e_o") || "null") as unknown,
      e_t: window.sessionStorage.getItem("e_t") || "",
    };
  } catch {
    return { e_o: null, e_t: "" };
  }
}

export function sendMeterStep(sessionId: string, step: string) {
  try {
    window.ecomfy?.step?.(sessionId, step);
  } catch {
    // El medidor nunca frena el funnel.
  }
}

export function sendMeterReject(sessionId: string, reason: "age_over_65" | "state_not_available") {
  try {
    window.ecomfy?.reject?.(sessionId, reason);
  } catch {
    // El medidor nunca frena el funnel.
  }
}

// ---------- ZIP ----------

export type X6uZipResult<T> =
  | { kind: "found"; data: T }
  | { kind: "missing" } // Zippopotam respondió que no existe
  | { kind: "unchecked" }; // no respondió a tiempo o dio otro error

const zipResults = new Map<string, Promise<X6uZipResult<unknown>>>();
const zipPageTimeoutMs = 3500; // el servidor corta a los 3 s; esto cubre una señal mala

/** Cada ZIP se consulta una sola vez por carga; después se usa la misma respuesta. */
export function lookupX6uZip<T>(zipCode: string): Promise<X6uZipResult<T>> {
  let result = zipResults.get(zipCode);

  if (!result) {
    result = (async (): Promise<X6uZipResult<unknown>> => {
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), zipPageTimeoutMs);

      try {
        const response = await fetch(`/api/zip/${zipCode}?strict=zippopotam&funnel=X6U`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (response.status === 404) return { kind: "missing" };
        if (!response.ok) return { kind: "unchecked" };
        return { kind: "found", data: await response.json() };
      } catch {
        return { kind: "unchecked" };
      } finally {
        window.clearTimeout(timeoutId);
      }
    })();
    zipResults.set(zipCode, result);
  }

  return result as Promise<X6uZipResult<T>>;
}

/** ZIP de Nueva York por su prefijo, para cuando no se pudo comprobar. */
export function isNewYorkZipPrefix(zipCode: string) {
  const prefix = Number(zipCode.slice(0, 3));
  return zipCode.startsWith("005") || (prefix >= 100 && prefix <= 149);
}
