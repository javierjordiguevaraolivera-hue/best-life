"use client";
// COPIA EXACTA de la huella del funnel (segurodevidaiul.org/src/components/fingerprint.ts).
// No cambiar nada aquí sin cambiarlo allá: si la fórmula difiere, los códigos dejan de coincidir
// y ya no se puede comparar al aplicante con los leads.
// Huella del navegador ("fingerprint"): un código que sale de cómo es el teléfono/navegador,
// no de lo que la persona escribe. Si vuelve a aplicar con otro nombre, teléfono o correo,
// la huella suele ser la misma. No usa cookies: sobrevive aunque borre cookies o use otra pestaña.
// Ojo: dos iPhone del mismo modelo y versión pueden dar la misma huella; por eso el servidor la
// combina con la IP y las cookies para decidir qué tan seguro es que sea la misma persona.

export type Fingerprint = { hash: string; signals: Record<string, string> };

let cached: Promise<Fingerprint> | null = null;
export const getFingerprint = () => (cached ??= build().catch(() => ({ hash: "", signals: {} })));

// Señales que entran al hash, ordenadas por nombre. Debe ser IGUAL en el funnel (se comparan las dos huellas).
// tz, tzOffset y langs NO entran (la persona las cambia desde los ajustes), ni audio (a veces tarda más
// de 1 s y sale vacío, y Safari le mete ruido en modo privado).
const HASH_KEYS = ["canvas", "cores", "dpr", "fonts", "gpu", "memory", "platform", "screen", "touch"];

async function build(): Promise<Fingerprint> {
  const n = navigator as Navigator & { deviceMemory?: number; userAgentData?: { platform?: string; mobile?: boolean } };
  const s: Record<string, string> = {
    screen: `${screen.width}x${screen.height}x${screen.colorDepth}`,
    dpr: String(window.devicePixelRatio || 1),
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone || "",
    tzOffset: String(new Date().getTimezoneOffset()),
    langs: (navigator.languages || [navigator.language]).join(","),
    cores: String(navigator.hardwareConcurrency || ""),
    memory: String(n.deviceMemory || ""),
    touch: String(navigator.maxTouchPoints || 0),
    platform: n.userAgentData?.platform || navigator.platform || "",
    gpu: gpu(),
    canvas: await sha(canvas()),
    audio: await audio(),
    fonts: fonts(),
  };
  // Las 13 señales se guardan completas en signals; el hash usa solo las de HASH_KEYS.
  const hash = await sha(HASH_KEYS.map((k) => `${k}=${s[k]}`).join("|"));
  return { hash, signals: s };
}

async function sha(text: string): Promise<string> {
  if (!text) return "";
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 32);
}

// Cada tarjeta gráfica / versión dibuja el mismo texto con diferencias mínimas.
function canvas(): string {
  try {
    const c = document.createElement("canvas");
    c.width = 240;
    c.height = 60;
    const x = c.getContext("2d");
    if (!x) return "";
    x.textBaseline = "top";
    x.font = "16px Arial";
    x.fillStyle = "#f60";
    x.fillRect(100, 1, 62, 20);
    x.fillStyle = "#069";
    x.fillText("Seguro de Vida IUL ñ 😃", 2, 15);
    x.fillStyle = "rgba(102,204,0,0.7)";
    x.fillText("Seguro de Vida IUL ñ 😃", 4, 17);
    x.beginPath();
    x.arc(50, 30, 20, 0, Math.PI * 2);
    x.stroke();
    return c.toDataURL();
  } catch {
    return "";
  }
}

function gpu(): string {
  try {
    const gl = document.createElement("canvas").getContext("webgl") as WebGLRenderingContext | null;
    if (!gl) return "";
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const v = ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
    const r = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    return `${v}~${r}`.slice(0, 200);
  } catch {
    return "";
  }
}

// El procesador de audio de cada aparato redondea distinto.
async function audio(): Promise<string> {
  try {
    const W = window as Window & { webkitOfflineAudioContext?: typeof OfflineAudioContext };
    const Ctx = window.OfflineAudioContext || W.webkitOfflineAudioContext;
    if (!Ctx) return "";
    const ctx = new Ctx(1, 5000, 44100);
    const osc = ctx.createOscillator();
    osc.type = "triangle";
    osc.frequency.value = 10000;
    const comp = ctx.createDynamicsCompressor();
    osc.connect(comp);
    comp.connect(ctx.destination);
    osc.start(0);
    const buf = await Promise.race([ctx.startRendering(), new Promise<null>((r) => setTimeout(() => r(null), 1000))]);
    if (!buf) return "";
    const d = buf.getChannelData(0);
    let sum = 0;
    for (let i = 4500; i < 5000; i++) sum += Math.abs(d[i] ?? 0);
    return sum.toFixed(6);
  } catch {
    return "";
  }
}

// Qué letras tiene instaladas el aparato (mide el ancho del texto con cada una).
function fonts(): string {
  try {
    const list = [
      "Arial",
      "Helvetica Neue",
      "Roboto",
      "Segoe UI",
      "Samsung Sans",
      "SF Pro Text",
      "Noto Sans",
      "Calibri",
      "Verdana",
      "Georgia",
      "Times New Roman",
      "Courier New",
      "Comic Sans MS",
      "Ubuntu",
    ];
    const x = document.createElement("canvas").getContext("2d");
    if (!x) return "";
    const w = (f: string) => ((x.font = `20px ${f}`), x.measureText("mmmmmmmmmlliWWW").width);
    const base = w("monospace");
    return list.filter((f) => w(`'${f}', monospace`) !== base).join(",");
  } catch {
    return "";
  }
}
