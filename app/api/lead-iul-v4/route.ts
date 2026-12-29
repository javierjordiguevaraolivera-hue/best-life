import { geolocation, ipAddress } from "@vercel/functions";
import { after, NextResponse, type NextRequest } from "next/server";
import { leadTokenCookieName } from "@/app/api/lead-token/route";
import { buildApplicationNumber } from "@/lib/application-number";
import { normalizeUsPhone } from "@/lib/phone";
import { validateLeadPhoneVerification } from "@/lib/phone-verification";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  createX6uCreatorId,
  seedX6uDeviceCookies,
  setX6uCreatorCookie,
  x6uCreatorCookie,
  x6uDeviceAtCookie,
  x6uDeviceCookie,
  x6uFunnelCode,
} from "@/lib/x6u-cookies";
import {
  avisarLeadPostHog,
  buildX6uPayload,
  saveX6uLead,
  saveX6uMetadata,
} from "@/lib/x6u-lead";

// Alcanza para los reintentos de X6U cuando Supabase falla o tarda.
export const maxDuration = 60;

type LeadPayload = {
  page?: string;
  answers?: Record<string, unknown>;
  meta?: {
    deviceId?: string;
    trustedFormCertUrl?: string;
    salePath?: "lead" | "call";
    adaccountName?: string;
    adId?: string;
    leadUrl?: string;
    phoneVerification?: unknown;
    phoneVerificationToken?: string;
  };
  // Solo los manda /iul-v4 (funnel X6U).
  funnelCode?: string;
  leadId?: string;
  leadAttempt?: number;
  leadAgeMs?: number;
  session_id?: string;
  fillSeconds?: number;
  leadUrl?: string;
  referrer?: string;
  fingerprint?: string;
  fingerprintSignals?: Record<string, string>;
  city?: string;
  phoneLookup?: { carrier?: string; phoneType?: string; phoneRegion?: string } | null;
  e_o?: unknown;
  e_t?: unknown;
};

const PHONE_WINDOW_MS = 6 * 60 * 60 * 1000;
const VELOCITY_WINDOW_MS = 30 * 60 * 1000;
const CLEANUP_EVERY_SUBMISSIONS = 100;
const MAX_TRACKED_KEYS_PER_STORE = 50000;
const deviceCookieName = "bf_iul_device_id";
const phoneAttempts = new Map<string, number[]>();
const ipAttempts = new Map<string, number[]>();
const deviceAttempts = new Map<string, number[]>();
let submissionsSinceCleanup = 0;
const stateAbbreviations: Record<string, string> = {
  Alabama: "AL",
  Alaska: "AK",
  Arizona: "AZ",
  Arkansas: "AR",
  California: "CA",
  Colorado: "CO",
  Connecticut: "CT",
  Delaware: "DE",
  Florida: "FL",
  Georgia: "GA",
  Hawaii: "HI",
  Idaho: "ID",
  Illinois: "IL",
  Indiana: "IN",
  Iowa: "IA",
  Kansas: "KS",
  Kentucky: "KY",
  Louisiana: "LA",
  Maine: "ME",
  Maryland: "MD",
  Massachusetts: "MA",
  Michigan: "MI",
  Minnesota: "MN",
  Mississippi: "MS",
  Missouri: "MO",
  Montana: "MT",
  Nebraska: "NE",
  Nevada: "NV",
  "New Hampshire": "NH",
  "New Jersey": "NJ",
  "New Mexico": "NM",
  "New York": "NY",
  "North Carolina": "NC",
  "North Dakota": "ND",
  Ohio: "OH",
  Oklahoma: "OK",
  Oregon: "OR",
  Pennsylvania: "PA",
  "Rhode Island": "RI",
  "South Carolina": "SC",
  "South Dakota": "SD",
  Tennessee: "TN",
  Texas: "TX",
  Utah: "UT",
  Vermont: "VT",
  Virginia: "VA",
  Washington: "WA",
  "West Virginia": "WV",
  Wisconsin: "WI",
  Wyoming: "WY",
  "District of Columbia": "DC",
};

function isAllowedOrigin(request: Request) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");

  if (!origin || !host) return false;

  try {
    const originUrl = new URL(origin);
    return originUrl.host === host;
  } catch {
    return false;
  }
}

function hasValidLeadToken(request: Request) {
  const headerToken = request.headers.get("x-lead-token")?.trim();
  const cookieToken = getRequestCookie(request, leadTokenCookieName).trim();

  return !!headerToken && !!cookieToken && headerToken === cookieToken;
}

function pruneAndCount(store: Map<string, number[]>, key: string, windowMs: number, now: number) {
  const recent = (store.get(key) || []).filter((timestamp) => now - timestamp <= windowMs);
  recent.push(now);
  store.set(key, recent);
  return recent.length;
}

function pruneStore(store: Map<string, number[]>, windowMs: number, now: number) {
  for (const [key, timestamps] of store) {
    const recent = timestamps.filter((timestamp) => now - timestamp <= windowMs);

    if (recent.length === 0) {
      store.delete(key);
    } else {
      store.set(key, recent);
    }
  }

  if (store.size <= MAX_TRACKED_KEYS_PER_STORE) return;

  const oldestFirst = [...store.entries()]
    .map(([key, timestamps]) => ({
      key,
      latest: Math.max(...timestamps),
    }))
    .sort((a, b) => a.latest - b.latest);
  const keysToDelete = store.size - MAX_TRACKED_KEYS_PER_STORE;

  for (let index = 0; index < keysToDelete; index += 1) {
    store.delete(oldestFirst[index].key);
  }
}

function maybePruneAttemptStores(now: number) {
  submissionsSinceCleanup += 1;

  if (submissionsSinceCleanup < CLEANUP_EVERY_SUBMISSIONS) return;

  submissionsSinceCleanup = 0;
  pruneStore(phoneAttempts, PHONE_WINDOW_MS, now);
  pruneStore(ipAttempts, VELOCITY_WINDOW_MS, now);
  pruneStore(deviceAttempts, VELOCITY_WINDOW_MS, now);
}

function getRequestCookie(request: Request, name: string) {
  const cookieHeader = request.headers.get("cookie") || "";
  const cookie = cookieHeader
    .split(";")
    .map((entry) => entry.trim())
    .find((entry) => entry.startsWith(`${name}=`));

  if (!cookie) return "";

  return decodeURIComponent(cookie.slice(name.length + 1));
}

function normalizeString(value: unknown) {
  return String(value || "").trim();
}

function normalizeState(value: unknown) {
  const state = normalizeString(value);
  if (/^[A-Za-z]{2}$/.test(state)) return state.toUpperCase();
  return stateAbbreviations[state] || "";
}

function normalizeZipCode(value: unknown) {
  return String(value || "").replace(/\D/g, "").slice(0, 5);
}

function getFunnelId(page?: string) {
  const normalizedPage = normalizeString(page).replace(/^\/+/, "");
  return normalizedPage || "home";
}

function getLeadLanguage() {
  const value = process.env.NEXT_PUBLIC_LEAD_LANGUAGE?.trim().toLowerCase();
  return value === "en" || value === "es" ? value : null;
}

function getLeadSource() {
  const value = process.env.NEXT_PUBLIC_LEAD_SOURCE?.trim().toLowerCase();
  return value === "network" || value === "internal" ? value : null;
}

function getLeadDomain() {
  const value = process.env.NEXT_PUBLIC_LEAD_DOMAIN?.trim().toLowerCase();
  return value || null;
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const X6U_SAVE_BUDGET_MS = 40_000;

/** Funnel X6U (/iul-v4). Las demás páginas siguen por el camino de siempre, más abajo. */
async function handleX6uLead(request: NextRequest, body: LeadPayload) {
  const receivedAt = Date.now();
  const withDeviceCookies = (response: NextResponse) => {
    try {
      seedX6uDeviceCookies(request, response);
    } catch {
      // Las cookies nuevas nunca frenan el lead.
    }
    return response;
  };
  const cookie = (name: string) => request.cookies.get(name)?.value?.trim() || "";

  const supabase = createSupabaseAdminClient();

  if (!supabase) {
    return withDeviceCookies(
      NextResponse.json(
        { error: "Supabase server credentials are not configured" },
        { status: 500 }
      )
    );
  }

  const answers = body.answers || {};
  const phoneNumber = normalizeUsPhone(answers.phoneNumber);

  if (phoneNumber.length !== 10) {
    return withDeviceCookies(
      NextResponse.json(
        {
          error: "No pudimos confirmar la verificación del teléfono.",
          riskFlags: ["invalid_length"],
        },
        { status: 422 }
      )
    );
  }

  const geo = geolocation(request);
  const requestIp =
    ipAddress(request) ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown";
  const deviceId = String(body.meta?.deviceId || cookie(deviceCookieName)).trim();
  const trustedFormCertUrl = normalizeString(body.meta?.trustedFormCertUrl);
  const adaccountName = normalizeString(body.meta?.adaccountName);
  const adId = normalizeString(body.meta?.adId);
  const leadUrl = normalizeString(body.meta?.leadUrl);
  const userAgent = normalizeString(request.headers.get("user-agent"));
  maybePruneAttemptStores(receivedAt);
  const duplicatePhoneCount = pruneAndCount(phoneAttempts, phoneNumber, PHONE_WINDOW_MS, receivedAt);
  const ipVelocityCount = requestIp !== "unknown"
    ? pruneAndCount(ipAttempts, requestIp, VELOCITY_WINDOW_MS, receivedAt)
    : 0;
  const deviceVelocityCount = deviceId
    ? pruneAndCount(deviceAttempts, deviceId, VELOCITY_WINDOW_MS, receivedAt)
    : 0;
  const riskFlags = [
    ...(duplicatePhoneCount >= 3 ? ["duplicate_phone"] : []),
    ...(ipVelocityCount >= 6 ? ["high_velocity_ip"] : []),
    ...(deviceVelocityCount >= 4 ? ["high_velocity_device"] : []),
  ];

  const submittedAt = new Date(receivedAt).toISOString();
  const funnelId = getFunnelId(body.page);
  const state = normalizeState(answers.state);
  const zipCode = normalizeZipCode(answers.zipCode);
  const phoneLookup = {
    carrier: normalizeString(body.phoneLookup?.carrier),
    phoneType: normalizeString(body.phoneLookup?.phoneType),
    phoneRegion: normalizeString(body.phoneLookup?.phoneRegion),
  };
  const pageLeadId = uuidPattern.test(normalizeString(body.leadId))
    ? normalizeString(body.leadId)
    : crypto.randomUUID();
  const leadAgeMs = Math.min(Math.max(Number(body.leadAgeMs) || 0, 0), 24 * 60 * 60 * 1000);
  const deadline = receivedAt + X6U_SAVE_BUDGET_MS;
  const creatorCookie = cookie(x6uCreatorCookie) || createX6uCreatorId();
  // El payload se arma una vez; leadId se completa cuando Supabase da el ID.
  const payload = buildX6uPayload("", {
    answers,
    state,
    zipCode,
    phoneNumber,
    city: body.city,
    carrier: phoneLookup.carrier,
    phoneType: phoneLookup.phoneType,
    ip: requestIp === "unknown" ? "" : requestIp,
    trustedFormCertUrl,
    sessionId: body.session_id,
    submittedAt,
    receivedAt,
    fillSeconds: body.fillSeconds,
    leadUrl: body.leadUrl || leadUrl,
    referrer: body.referrer,
    userAgent,
    deviceId: cookie(x6uDeviceCookie) || deviceId,
    deviceSeenAt: cookie(x6uDeviceAtCookie),
    creatorCookie,
    fingerprint: body.fingerprint,
    fingerprintSignals: body.fingerprintSignals,
    fbp: cookie("_fbp"),
    fbc: cookie("_fbc"),
    ttp: cookie("_ttp"),
    geo,
    riskFlags,
  });

  // leads.lead_id es texto y lo pone Supabase, no la página.
  const savedLead = await saveX6uLead({
    supabase,
    table: process.env.SUPABASE_LEADS_TABLE?.trim() || "leads",
    row: {
      funnel_id: funnelId,
      age_group: normalizeString(answers.ageGroup),
      insurance_goal: normalizeString(answers.insuranceGoal),
      state: state || null,
      zip_code: zipCode,
      first_name: normalizeString(answers.firstName),
      last_name: normalizeString(answers.lastName),
      phone_number: phoneNumber,
      email: normalizeString(answers.email),
      lead_status: body.meta?.salePath === "call" ? "pending_call" : "ready_for_sell",
      trustedform_cert_url: trustedFormCertUrl || null,
      language: getLeadLanguage(),
      source: getLeadSource(),
      domain: getLeadDomain(),
      sub1: normalizeString(answers.sub1) || null,
      sub2: normalizeString(answers.sub2) || null,
      ad_id: adId || null,
      funnel_type: "C",
      city: payload.lead.city || null,
      carrier: payload.lead.carrier || null,
      ip_address: payload.lead.ip || null,
      platform: payload.url_parametros.platform || null,
      channel: payload.url_parametros.channel || null,
      acquisition_type: payload.url_parametros.acquisition_type || null,
      vertical: "iul_insurance",
    },
    firstTapAt: receivedAt - leadAgeMs,
    isRepeated: Number(body.leadAttempt) > 1,
    deadline,
  });

  if (!savedLead) {
    return withDeviceCookies(
      NextResponse.json(
        { error: "No pudimos guardar el lead en Supabase" },
        { status: 502 }
      )
    );
  }

  const { leadId } = savedLead;
  payload.metadata.leadId = leadId;
  const savedMetadata = await saveX6uMetadata({
    supabase,
    table: process.env.SUPABASE_LEAD_METADATA_TABLE?.trim() || "lead_metadata",
    row: {
      lead_id: leadId,
      application_id: buildApplicationNumber(leadId),
      source: "best-life-next-iul-v4",
      page: body.page || "home",
      submitted_at: submittedAt,
      ip_address: requestIp,
      geolocation: geo,
      device_id: deviceId || null,
      validation: {
        phoneCountry: "US",
        phoneProvider: "veriphone",
        phoneType: phoneLookup.phoneType,
        phoneCarrier: phoneLookup.carrier,
        phoneRegion: phoneLookup.phoneRegion,
        duplicatePhoneCount,
        ipVelocityCount,
        deviceVelocityCount,
        flags: riskFlags,
      },
      risk_flags: riskFlags,
      adaccount_name: adaccountName || null,
      lead_url: leadUrl || null,
      payload,
    },
    mustLook: savedLead.existed,
    deadline,
  });

  if (!savedMetadata) {
    return withDeviceCookies(
      NextResponse.json(
        { error: "No pudimos guardar la metadata del lead en Supabase" },
        { status: 502 }
      )
    );
  }

  if (savedMetadata.savedNow) {
    const host = (request.headers.get("host") || "").split(":")[0];

    after(async () => {
      try {
        await avisarLeadPostHog({
          leadId: pageLeadId,
          session_id: normalizeString(body.session_id),
          origen: body.e_o && typeof body.e_o === "object" ? body.e_o : {},
          prueba: !!body.e_t || host === "localhost" || host.endsWith(".vercel.app"),
          ip: payload.lead.ip,
        });
      } catch {
        // El lead ya quedó guardado: si PostHog falla, no pasa nada más.
      }
    });
  }

  const response = withDeviceCookies(
    NextResponse.json({
      ok: true,
      saved: true,
      leadId,
    })
  );

  try {
    setX6uCreatorCookie(request, response, savedMetadata.creatorCookie || creatorCookie);
  } catch {
    // Igual que arriba.
  }

  response.cookies.delete(leadTokenCookieName);
  return response;
}

export async function POST(request: NextRequest) {
  if (!isAllowedOrigin(request) || !hasValidLeadToken(request)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = (await request.json().catch(() => null)) as LeadPayload | null;

  if (!body?.answers) {
    return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
  }

  if (body.funnelCode === x6uFunnelCode) {
    return handleX6uLead(request, body);
  }

  const supabase = createSupabaseAdminClient();

  if (!supabase) {
    return NextResponse.json(
      { error: "Supabase server credentials are not configured" },
      { status: 500 }
    );
  }

  const geo = geolocation(request);
  const requestIp =
    ipAddress(request) ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown";
  const phoneValidation = validateLeadPhoneVerification({
    phone: body.answers.phoneNumber,
    verificationToken: body.meta?.phoneVerificationToken,
    verification: body.meta?.phoneVerification,
  });
  const deviceId = String(body.meta?.deviceId || getRequestCookie(request, deviceCookieName)).trim();
  const trustedFormCertUrl = normalizeString(body.meta?.trustedFormCertUrl);
  const adaccountName = normalizeString(body.meta?.adaccountName);
  const adId = normalizeString(body.meta?.adId);
  const leadUrl = normalizeString(body.meta?.leadUrl);
  const userAgent = normalizeString(request.headers.get("user-agent"));
  const now = Date.now();
  maybePruneAttemptStores(now);
  const duplicatePhoneCount = phoneValidation.normalized
    ? pruneAndCount(phoneAttempts, phoneValidation.normalized, PHONE_WINDOW_MS, now)
    : 0;
  const ipVelocityCount = requestIp !== "unknown"
    ? pruneAndCount(ipAttempts, requestIp, VELOCITY_WINDOW_MS, now)
    : 0;
  const deviceVelocityCount = deviceId
    ? pruneAndCount(deviceAttempts, deviceId, VELOCITY_WINDOW_MS, now)
    : 0;
  const cleanedAnswers = Object.fromEntries(
    Object.entries(body.answers).filter(([, value]) => value !== "" && value != null)
  );
  const riskFlags = [
    ...phoneValidation.flags,
    ...(duplicatePhoneCount >= 3 ? ["duplicate_phone"] : []),
    ...(ipVelocityCount >= 6 ? ["high_velocity_ip"] : []),
    ...(deviceVelocityCount >= 4 ? ["high_velocity_device"] : []),
  ];

  if (!phoneValidation.isValid) {
    return NextResponse.json(
      {
        error: "No pudimos confirmar la verificación del teléfono.",
        riskFlags,
      },
      { status: 422 }
    );
  }

  const restAnswers = Object.fromEntries(
    Object.entries(cleanedAnswers).filter(([key]) => key !== "phoneNumber")
  );
  const submittedAt = new Date().toISOString();
  const funnelId = getFunnelId(body.page);
  const state = normalizeState(restAnswers.state);
  const zipCode = normalizeZipCode(restAnswers.zipCode);
  const salePath = body.meta?.salePath === "call" ? "call" : "lead";
  const leadStatus = salePath === "call" ? "pending_call" : "ready_for_sell";
  const leadLanguage = getLeadLanguage();
  const leadSource = getLeadSource();
  const leadDomain = getLeadDomain();
  const sub1 = normalizeString(restAnswers.sub1);
  const sub2 = normalizeString(restAnswers.sub2);
  const lead = {
    submittedAt,
    source: "best-life-next-iul-v4",
    pagina: body.page || "home",
    funnelId,
    language: leadLanguage,
    leadSource,
    domain: leadDomain,
    sub1,
    sub2,
    adaccountName: adaccountName || null,
    adId: adId || null,
    ipAddress: requestIp,
    userAgent: userAgent || null,
    geolocation: geo,
    trustedFormCertUrl,
    salePath,
    leadStatus,
    ...restAnswers,
    state,
    zipCode,
    phoneNumber: phoneValidation.normalized,
    validation: {
      phoneCountry: "US",
      phoneProvider: "veriphone",
      phoneType: phoneValidation.evidence?.phoneType,
      phoneCarrier: phoneValidation.evidence?.carrier,
      phoneRegion: phoneValidation.evidence?.phoneRegion,
      duplicatePhoneCount,
      ipVelocityCount,
      deviceVelocityCount,
      flags: riskFlags,
    },
  };
  const tableName = process.env.SUPABASE_LEADS_TABLE?.trim() || "leads";
  const metadataTableName = process.env.SUPABASE_LEAD_METADATA_TABLE?.trim() || "lead_metadata";
  const { data, error } = await supabase
    .from(tableName)
    .insert({
      funnel_id: funnelId,
      age_group: normalizeString(restAnswers.ageGroup),
      insurance_goal: normalizeString(restAnswers.insuranceGoal),
      state,
      zip_code: zipCode,
      first_name: normalizeString(restAnswers.firstName),
      last_name: normalizeString(restAnswers.lastName),
      phone_number: phoneValidation.normalized,
      email: normalizeString(restAnswers.email),
      lead_status: leadStatus,
      trustedform_cert_url: trustedFormCertUrl || null,
      language: leadLanguage,
      source: leadSource,
      domain: leadDomain,
      sub1: sub1 || null,
      sub2: sub2 || null,
      ad_id: adId || null,
    })
    .select("lead_id")
    .single();

  if (error) {
    console.error("Supabase lead insert failed", error);
    return NextResponse.json(
      { error: "No pudimos guardar el lead en Supabase" },
      { status: 502 }
    );
  }

  // Upsert: el pipeline de venta puede crear la fila de metadata (solo con
  // lead_status_history) milisegundos despues del INSERT de leads; si gana esa
  // carrera, un insert normal choca con 23505. El upsert rellena esa fila
  // actualizando SOLO estas columnas, sin pisar lo que escribio el pipeline.
  const { error: metadataError } = await supabase
    .from(metadataTableName)
    .upsert(
      {
        lead_id: data.lead_id,
        application_id: buildApplicationNumber(data.lead_id),
        source: lead.source,
        page: lead.pagina,
        submitted_at: submittedAt,
        ip_address: requestIp,
        geolocation: geo,
        device_id: deviceId || null,
        validation: lead.validation,
        risk_flags: riskFlags,
        adaccount_name: adaccountName || null,
        lead_url: leadUrl || null,
        payload: lead,
      },
      { onConflict: "lead_id" },
    );

  if (metadataError) {
    console.error("Supabase lead metadata insert failed", metadataError);
    return NextResponse.json(
      { error: "No pudimos guardar la metadata del lead en Supabase" },
      { status: 502 }
    );
  }

  const response = NextResponse.json({
    ok: true,
    saved: true,
    leadId: data?.lead_id ?? null,
  });


  response.cookies.delete(leadTokenCookieName);
  return response;
}
