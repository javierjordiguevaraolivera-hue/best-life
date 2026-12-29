import "server-only";

// Todo lo de este archivo corre solo para el funnel X6U (/iul-v4).

const urlParamNames = [
  "ad_id", "adset_id", "platform", "channel", "acquisition_type", "adaccount_name",
  "sub1", "sub2", "creator",
  "utm_source", "utm_medium", "utm_campaign", "utm_id", "utm_content", "utm_term",
] as const;

const fingerprintSignalNames = [
  "screen", "dpr", "tz", "tzOffset", "langs", "cores", "memory",
  "touch", "platform", "gpu", "canvas", "audio", "fonts",
] as const;

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : value == null ? "" : String(value);
}

function inApp(u: string) {
  if (!u) return '';
  if (/Instagram/i.test(u)) return 'instagram';
  if (/musical_ly|BytedanceWebview|TikTok|trill_/i.test(u)) return 'tiktok';
  if (/FBAN|FBAV|FB_IAB|FBIOS|FB4A|MessengerForiOS|Orca-Android/i.test(u)) return 'facebook';
  if (/Snapchat|Twitter|LinkedInApp|Pinterest|Line\/|GSA\/|KAKAOTALK|WhatsApp|; wv\)/i.test(u)) return 'other_app';
  if (/iPhone|iPad|iPod/i.test(u) && !/Safari\/|CriOS|FxiOS|EdgiOS/i.test(u)) return 'other_app';
  return 'browser';
}

function getSearchParams(leadUrl: string) {
  try {
    return new URL(leadUrl).searchParams;
  } catch {
    return new URLSearchParams();
  }
}

function getFingerprintSignals(value: unknown) {
  if (!value || typeof value !== "object" || Object.keys(value).length === 0) return {};
  const signals = value as Record<string, unknown>;
  return Object.fromEntries(fingerprintSignalNames.map((name) => [name, text(signals[name])]));
}

function getSecondsSince(isoDate: string, now: number) {
  const startedAt = Date.parse(isoDate);
  return Number.isFinite(startedAt) ? Math.max(0, Math.round((now - startedAt) / 1000)) : "";
}

export type X6uPayloadInput = {
  leadId: string;
  leadStatus: "pending_call" | "ready_for_sell";
  answers: Record<string, unknown>;
  state: string;
  zipCode: string;
  phoneNumber: string;
  city: unknown;
  carrier: string;
  phoneType: string;
  ip: string;
  trustedFormCertUrl: string;
  sessionId: unknown;
  submittedAt: string;
  receivedAt: number;
  fillSeconds: unknown;
  leadUrl: unknown;
  referrer: unknown;
  userAgent: string;
  deviceId: string;
  deviceSeenAt: string;
  creatorCookie: string;
  fingerprint: unknown;
  fingerprintSignals: unknown;
  fbp: string;
  fbc: string;
  ttp: string;
  geo: {
    city?: string;
    countryRegion?: string;
    postalCode?: string;
    country?: string;
    latitude?: string;
    longitude?: string;
  };
  riskFlags: string[];
};

/** El JSON que recibe n8n: siempre los mismos campos, vacíos si no hay dato. */
export function buildX6uPayload(input: X6uPayloadInput) {
  const leadUrl = text(input.leadUrl);
  const params = getSearchParams(leadUrl);
  const city = text(input.city);
  const region = text(input.geo.countryRegion);
  const fillSeconds = Number(input.fillSeconds);
  const hasFillSeconds = input.fillSeconds !== "" && input.fillSeconds != null && Number.isFinite(fillSeconds);

  return {
    lead: {
      ageRange: text(input.answers.ageGroup),
      insuranceGoal: text(input.answers.insuranceGoal),
      firstName: text(input.answers.firstName),
      lastName: text(input.answers.lastName),
      email: text(input.answers.email),
      phoneNumber: input.phoneNumber,
      zipCode: input.zipCode,
      state: input.state,
      city,
      carrier: input.carrier,
      ip: input.ip,
      otp: false,
      verificationSid: "",
      trustedFormCertUrl: input.trustedFormCertUrl,
      domain: "best-life.pro",
      path: "/iul-v4",
      language: "es",
      leadStatus: input.leadStatus,
    },
    url_parametros: Object.fromEntries(urlParamNames.map((name) => [name, params.get(name) ?? ""])),
    metadata: {
      leadId: input.leadId,
      session_id: text(input.sessionId),
      funnelCode: "X6U",
      funnelVersion: "v1",
      submittedAt: input.submittedAt,
      consentConfirmedAt: "",
      fillSeconds: hasFillSeconds ? fillSeconds : "",
      leadUrl,
      referrer: text(input.referrer),
      userAgent: input.userAgent,
      inAppBrowser: inApp(input.userAgent),
      deviceId: input.deviceId,
      secondsSinceFirstVisit: getSecondsSince(input.deviceSeenAt, input.receivedAt),
      creatorCookie: input.creatorCookie,
      fingerprint: text(input.fingerprint),
      fingerprintSignals: getFingerprintSignals(input.fingerprintSignals),
      clickIds: {
        fbp: input.fbp,
        fbc: input.fbc,
        ttp: input.ttp,
        fbclid: params.get("fbclid") ?? "",
        ttclid: params.get("ttclid") ?? "",
        gclid: params.get("gclid") ?? "",
        gbraid: params.get("gbraid") ?? "",
        wbraid: params.get("wbraid") ?? "",
      },
      geolocation: {
        city: text(input.geo.city),
        countryRegion: region,
        postalCode: text(input.geo.postalCode),
        country: text(input.geo.country),
        latitude: text(input.geo.latitude),
        longitude: text(input.geo.longitude),
      },
      locationSource: city ? "zip" : "",
      matchesZipState: input.state && region ? input.state === region : "",
      validation: { phoneProvider: "veriphone", phoneType: input.phoneType },
      riskFlags: input.riskFlags,
    },
  };
}

// ---------- Envío a n8n ----------

const maxTries = 3;
const tryTimeoutMs = 10_000;
const retryPauseMs = 500;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * n8n guarda el lead en Supabase; aquí solo se entrega. true = n8n respondió 2xx.
 * Todos los intentos llevan el mismo cuerpo, con el mismo metadata.leadId.
 * En los logs nunca va la dirección, el encabezado ni los datos del lead.
 */
export async function sendX6uLeadToN8n(payload: ReturnType<typeof buildX6uPayload>) {
  const url = process.env.WEBHOOK_URL?.trim();
  const headerName = process.env.WEBHOOK_HEADER?.trim();
  const headerValue = process.env.WEBHOOK_TOKEN;

  if (!url || !headerName || !headerValue?.trim()) {
    console.error("X6U n8n: falta WEBHOOK_URL, WEBHOOK_HEADER o WEBHOOK_TOKEN");
    return false;
  }

  const body = JSON.stringify(payload);

  for (let tryNumber = 1; tryNumber <= maxTries; tryNumber += 1) {
    if (tryNumber > 1) await wait(retryPauseMs);

    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", [headerName]: headerValue },
        body,
        cache: "no-store",
        redirect: "manual", // la clave no viaja a otra dirección
        signal: AbortSignal.timeout(tryTimeoutMs),
      });
      void response.body?.cancel().catch(() => {});
      if (response.ok) return true;
      console.error(`X6U n8n: intento ${tryNumber}, respuesta ${response.status}`);
    } catch (error) {
      console.error(`X6U n8n: intento ${tryNumber}, ${error instanceof Error ? error.name : "error"}`);
    }
  }

  return false;
}

// ---------- PostHog: lead entregado ----------

/* eslint-disable @typescript-eslint/no-explicit-any */
export async function avisarLeadPostHog(d: any) {
  if (!d.session_id) return;
  const o = d.origen || {}; // lo que llegó en e_o
  const props: Record<string, unknown> = {};
  for (const k of ['utm_source','utm_medium','utm_campaign','utm_content','utm_term','utm_id','ad_id','adset_id','platform','channel','acquisition_type','adaccount_name','fbclid','ttclid','gclid','traffic_reasons'])
    if (o[k]) props[k] = String(o[k]).slice(0, 300);
  Object.assign(props, {
    session_id: d.session_id,
    funnel_id: 'X6U', funnel_name: 'Best Life IUL', funnel_type: 'C', funnel_version: 'v1',
    environment: d.prueba ? 'test' : 'production', // prueba = llegó e_t, o el host es localhost o termina en .vercel.app
    traffic_flag: o.traffic_flag === 'suspect' ? 'suspect' : 'ok',
    $process_person_profile: false, $lib: 'ecomfy',
    $ip: d.ip, // la IP de la persona. PostHog saca de ahí ciudad, estado y país
    $host: 'best-life.pro', $pathname: '/iul-v4'
  });
  await fetch('https://d.iulfunnels.online/i/v0/e/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(5000),
    body: JSON.stringify({ api_key: 'phc_tHx9psBHrxu7Y3y6wCjpfMBtoCaqeqV72FnFUtDaFaFF', event: 'lead_submitted', uuid: d.leadId, distinct_id: d.session_id, timestamp: new Date().toISOString(), properties: props })
  });
}
/* eslint-enable @typescript-eslint/no-explicit-any */
