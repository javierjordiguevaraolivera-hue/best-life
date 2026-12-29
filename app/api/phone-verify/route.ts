import { NextResponse } from "next/server";
import {
  createPhoneVerificationToken,
  verifyPhoneWithVeriphone,
  type VeriphoneResponse,
} from "@/lib/phone-verification";

function isAllowedOrigin(request: Request) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (!origin || !host) return false;

  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

// Funnel X6U: Veriphone no decide nada, solo da el carrier y el tipo de línea.
async function lookupPhoneForX6u(phone: unknown) {
  const seen: { raw: VeriphoneResponse | null } = { raw: null };
  const result = await verifyPhoneWithVeriphone(phone, {
    fetchImpl: async (input, init) => {
      const response = await fetch(input, init);
      if (response.ok) seen.raw = await response.clone().json().catch(() => null);
      return response;
    },
  });
  const known = (value: unknown) => {
    const text = String(value || "").trim();
    return text.toLowerCase() === "unknown" ? "" : text;
  };

  return NextResponse.json({
    ok: result.isValid,
    normalized: result.normalized,
    flags: result.flags,
    lookup: {
      carrier: known(seen.raw?.carrier),
      phoneType: known(seen.raw?.phone_type).toLowerCase(),
      phoneRegion: known(seen.raw?.phone_region),
      countryCode: known(seen.raw?.country_code).toUpperCase(),
    },
  });
}

export async function POST(request: Request) {
  if (!isAllowedOrigin(request)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = (await request.json().catch(() => null)) as { phone?: unknown } | null;

  if (new URL(request.url).searchParams.get("funnel") === "X6U") {
    return lookupPhoneForX6u(body?.phone);
  }

  const result = await verifyPhoneWithVeriphone(body?.phone);
  const verificationToken = result.isValid
    ? createPhoneVerificationToken(result.normalized)
    : null;
  const ok = result.isValid && !!verificationToken;
  const flags = ok
    ? result.flags
    : verificationToken || !result.isValid
      ? result.flags
      : [...result.flags, "veriphone_not_configured"];
  const status = ok
    ? 200
    : flags.includes("veriphone_not_configured")
      ? 503
      : flags.includes("veriphone_request_failed")
        ? 502
        : 422;

  return NextResponse.json(
    {
      ok,
      normalized: result.normalized,
      reason: ok ? null : result.reason || "No pudimos verificar el número ahora mismo.",
      flags,
      veriphone: ok ? result.veriphone : null,
      verificationToken: ok ? verificationToken : null,
    },
    { status },
  );
}
