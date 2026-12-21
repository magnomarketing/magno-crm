/**
 * 069 — Handler de `POST /api/v1/agent/simulate`: probar el agente sin
 * WhatsApp. La regla vive en `server/lab/simular.ts` (el camino del
 * Laboratorio); aquí solo se valida, se limita y se traduce el resultado a la
 * respuesta pública.
 */
import { z } from "zod";
import { apiError, parseBody, withAuth } from "@/lib/api";
import { canConfigure } from "@/lib/auth/roles";
import { checkRateLimit } from "@/lib/rate-limit";
import { GUIA_DEL_PAR } from "@/server/onboarding/guide";
import { MAX_HISTORIAL, MAX_TEXTO, MAX_TURNOS, probarManual, simular, terminarPruebaManual } from "@/server/lab/simular";
import { leerConfigDespacho } from "@/server/brains/config";
import { conSesion } from "./compartido";

/**
 * Simulaciones por minuto y por NEGOCIO, no por llave: cada una gasta saldo
 * del proveedor de IA del negocio, y tres llaves no deberían triplicar el
 * gasto posible. Una tanda de escenarios de la guía cabe de sobra.
 */
export const SIMULACIONES_POR_MINUTO = 10;

/**
 * Una sola simulación a la vez por negocio: el cerebro conversa de verdad y
 * dos tandas encimadas se estorban (y duplican el gasto) sin que nadie lo vea.
 */
const enCurso = new Set<string>();

const texto = z.string().trim().min(1).max(MAX_TEXTO);
const cuerpo = z.object({
  turns: z.array(texto).min(1).max(MAX_TURNOS),
  history: z
    .array(z.object({ role: z.enum(["customer", "agent"]), text: texto }))
    .max(MAX_HISTORIAL)
    .default([]),
  contactName: z.string().trim().max(80).optional(),
});

const conversationId = z.string().regex(/^cv_[a-z0-9]{20}$/);
const cuerpoManual = z.object({ message: texto, conversationId: conversationId.optional() });
const cierreManual = z.object({ conversationId });

export const POST = conSesion(async (session, req: Request) => {
  const body = await parseBody(req, cuerpo);
  if (!body.ok) return body.response;
  const { organizationId } = session;
  return ejecutar(organizationId, async () => {
    const resultado = await simular({ organizationId, ...body.data });
    if (!resultado.ok) return sinCerebro(resultado.detalle);
    return Response.json({
      simulated: true,
      notice:
        "Simulación: no se envió ningún mensaje por WhatsApp y la conversación de prueba se borró al terminar; las citas son de prueba y no llegan a ningún calendario. Sí se gastó saldo del proveedor de IA del negocio.",
      turns: resultado.turns,
    });
  });
});

export const POST_MANUAL = withAuth(async (session, req: Request) => {
  if (!canConfigure(session.role)) {
    return apiError(403, "forbidden", "Solo un dueño o administrador puede probar al agente");
  }
  if (!req.headers.get("content-type")?.includes("application/json")) {
    return apiError(415, "invalid_content_type", "Envía JSON");
  }
  const body = await parseBody(req, cuerpoManual);
  if (!body.ok) return body.response;
  const { organizationId, userId } = session;
  if (!leerConfigDespacho().active) return sinCerebro("No hay un agente conectado.");
  return ejecutar(organizationId, async () => {
    const resultado = await probarManual(organizationId, userId, body.data.message, body.data.conversationId);
    if (!resultado) return apiError(404, "prueba_vencida", "La conversación de prueba ya no está disponible. Inicia una nueva.");
    return Response.json(resultado, { headers: { "Cache-Control": "private, no-store" } });
  });
});

export const DELETE_MANUAL = withAuth(async (session, req: Request) => {
  if (!canConfigure(session.role)) {
    return apiError(403, "forbidden", "Solo un dueño o administrador puede cerrar la prueba");
  }
  const body = await parseBody(req, cierreManual);
  if (!body.ok) return body.response;
  return serializar(session.organizationId, async () => {
    await terminarPruebaManual(session.organizationId, session.userId, body.data.conversationId);
    return new Response(null, { status: 204 });
  });
});

function sinCerebro(detalle: string) {
  return Response.json({
    error: {
      code: "sin_cerebro",
      message: `${detalle} Se conecta en el despliegue con BRAIN_DISPATCH_URL y BOT_API_KEY.`,
      enlaces: [{ titulo: "Cómo conectar tu agente (Nea u otro)", url: GUIA_DEL_PAR }],
    },
  }, { status: 409 });
}

async function ejecutar(organizationId: string, responder: () => Promise<Response>) {
  const limite = checkRateLimit(`api_v1_simulate:${organizationId}`, {
    windowMs: 60_000,
    max: SIMULACIONES_POR_MINUTO,
  });
  if (!limite.allowed) {
    const res = apiError(
      429,
      "rate_limited",
      `Máximo ${SIMULACIONES_POR_MINUTO} simulaciones por minuto por negocio; espera un minuto`
    );
    res.headers.set("Retry-After", "60");
    return res;
  }
  return serializar(organizationId, responder);
}

async function serializar(organizationId: string, responder: () => Promise<Response>) {
  if (enCurso.has(organizationId)) {
    return apiError(409, "simulacion_en_curso", "Ya hay una simulación corriendo en este negocio; espera a que termine");
  }

  enCurso.add(organizationId);
  try {
    return await responder();
  } finally {
    enCurso.delete(organizationId);
  }
}
