import type { NextRequest, NextResponse } from "next/server";

// Cookies que siembra el servidor solo para el funnel X6U (/iul-v4).
export const x6uFunnelCode = "X6U";
export const x6uDeviceCookie = "ec_dev";
export const x6uDeviceAtCookie = "ec_dev_at";
export const x6uCreatorCookie = "ec_creator";

const todayDeviceCookie = "bf_iul_device_id";
const maxAge = 45 * 24 * 60 * 60;

function cookieOptions(request: NextRequest) {
  const forwarded = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const isHttp = (forwarded || request.nextUrl.protocol.replace(":", "")) === "http";
  const host = request.headers.get("host")?.split(":")[0] || "";
  const isLocal = host === "localhost" || host === "127.0.0.1";

  return {
    httpOnly: true,
    maxAge,
    path: "/",
    sameSite: "lax" as const,
    secure: !(isHttp && isLocal),
  };
}

/** Pone ec_dev y ec_dev_at solo si faltan. Devuelve true si puso alguna. */
export function seedX6uDeviceCookies(request: NextRequest, response: NextResponse) {
  let seeded = false;

  if (!request.cookies.get(x6uDeviceCookie)?.value) {
    const value = request.cookies.get(todayDeviceCookie)?.value || crypto.randomUUID();
    response.cookies.set(x6uDeviceCookie, value, cookieOptions(request));
    seeded = true;
  }

  if (!request.cookies.get(x6uDeviceAtCookie)?.value) {
    response.cookies.set(x6uDeviceAtCookie, new Date().toISOString(), cookieOptions(request));
    seeded = true;
  }

  return seeded;
}

export function createX6uCreatorId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function setX6uCreatorCookie(request: NextRequest, response: NextResponse, value: string) {
  if (request.cookies.get(x6uCreatorCookie)?.value) return;
  response.cookies.set(x6uCreatorCookie, value, cookieOptions(request));
}
