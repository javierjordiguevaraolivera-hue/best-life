import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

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

/** El JSON de la columna payload: siempre los mismos campos, vacíos si no hay dato. */
export function buildX6uPayload(leadId: string, input: X6uPayloadInput) {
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
    },
    url_parametros: Object.fromEntries(urlParamNames.map((name) => [name, params.get(name) ?? ""])),
    metadata: {
      leadId,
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

// ---------- Guardar sin perder ni duplicar ----------

const maxTries = 4; // el primer intento y hasta 3 reintentos
const insertTimeoutMs = 8000;
const queryTimeoutMs = 4000;
const clockMarginMs = 10_000;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * leads.lead_id es texto y lo pone Supabase (gen_eid), así que un intento repetido no choca solo.
 * Por eso, antes de volver a insertar se busca si el intento anterior de este mismo lead ya entró.
 */
export async function saveX6uLead({
  supabase,
  table,
  row,
  firstTapAt,
  isRepeated,
  deadline,
}: {
  supabase: SupabaseClient;
  table: string;
  row: Record<string, unknown> & { funnel_id: string; phone_number: string };
  firstTapAt: number;
  isRepeated: boolean;
  deadline: number;
}): Promise<{ leadId: string; existed: boolean } | null> {
  const since = new Date(firstTapAt - clockMarginMs).toISOString();
  let mustLook = isRepeated;

  const findSaved = async () => {
    const { data, error } = await supabase
      .from(table)
      .select("lead_id")
      .eq("funnel_id", row.funnel_id)
      .eq("phone_number", row.phone_number)
      .gte("created_at", since)
      .order("created_at", { ascending: true })
      .limit(1)
      .abortSignal(AbortSignal.timeout(queryTimeoutMs));
    if (error) throw error;
    return data?.[0]?.lead_id ? String(data[0].lead_id) : "";
  };

  for (let tryNumber = 0; tryNumber < maxTries && Date.now() < deadline; tryNumber += 1) {
    if (tryNumber > 0) await wait(300 * tryNumber);

    try {
      if (mustLook) {
        const savedId = await findSaved();
        if (savedId) return { leadId: savedId, existed: true };
      }

      mustLook = true;
      const { data, error } = await supabase
        .from(table)
        .insert(row)
        .select("lead_id")
        .abortSignal(AbortSignal.timeout(insertTimeoutMs))
        .single();
      if (error) throw error;
      if (data?.lead_id) return { leadId: String(data.lead_id), existed: false };
    } catch (error) {
      console.error("Supabase lead insert failed", error);
    }
  }

  // El último intento pudo haber entrado aunque la respuesta no llegara.
  try {
    const savedId = await findSaved();
    if (savedId) return { leadId: savedId, existed: true };
  } catch (error) {
    console.error("Supabase lead lookup failed", error);
  }

  return null;
}

/**
 * El pipeline de venta puede crear antes la fila de metadata solo con lead_status_history:
 * por eso "ya la tiene" significa que ya tiene submitted_at, y se usa upsert como siempre.
 */
export async function saveX6uMetadata({
  supabase,
  table,
  row,
  mustLook: initialMustLook,
  deadline,
}: {
  supabase: SupabaseClient;
  table: string;
  row: Record<string, unknown> & { lead_id: string };
  mustLook: boolean;
  deadline: number;
}): Promise<{ savedNow: boolean; creatorCookie: string } | null> {
  let mustLook = initialMustLook;
  let triedToWrite = false;

  const findSaved = async () => {
    const { data, error } = await supabase
      .from(table)
      .select("submitted_at,payload")
      .eq("lead_id", row.lead_id)
      .limit(1)
      .abortSignal(AbortSignal.timeout(queryTimeoutMs));
    if (error) throw error;
    const saved = data?.[0];
    if (!saved?.submitted_at) return null;
    const metadata = (saved.payload as { metadata?: { creatorCookie?: unknown } } | null)?.metadata;
    return { savedNow: triedToWrite, creatorCookie: text(metadata?.creatorCookie) };
  };

  for (let tryNumber = 0; tryNumber < maxTries && Date.now() < deadline; tryNumber += 1) {
    if (tryNumber > 0) await wait(300 * tryNumber);

    try {
      if (mustLook) {
        const saved = await findSaved();
        if (saved) return saved;
      }

      mustLook = true;
      triedToWrite = true;
      const { error } = await supabase
        .from(table)
        .upsert(row, { onConflict: "lead_id" })
        .abortSignal(AbortSignal.timeout(insertTimeoutMs));
      if (error) throw error;
      return { savedNow: true, creatorCookie: "" };
    } catch (error) {
      console.error("Supabase lead metadata insert failed", error);
    }
  }

  try {
    return await findSaved();
  } catch (error) {
    console.error("Supabase lead metadata lookup failed", error);
    return null;
  }
}

// ---------- PostHog: lead guardado ----------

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
