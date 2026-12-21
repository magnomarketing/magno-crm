import { and, asc, eq, gt, lte } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import { leerConfigDespacho } from "@/server/brains/config";
import { olvidar, turnoPorDespacho } from "./runner";

/**
 * 069 — Probar el agente sin WhatsApp (`POST /api/v1/agent/simulate` y la
 * herramienta `simulate_conversation` del MCP).
 *
 * En Vocero Cloud esto es un «ensayo» que Nea corre aparte. En la raíz el
 * cerebro puede ser cualquiera (Nea u otro), así que se usa el mismo camino
 * que ya prueba el Laboratorio: cada línea entra como un mensaje del cliente
 * en una conversación `is_test`, se le despacha al cerebro que de verdad
 * contesta, y su respuesta vuelve por `/api/bot/messages`, que la guarda sin
 * enviarla (el sender lanza `sandbox_violation` para `is_test`: no se toca).
 * Una cita de prueba tampoco llega a ningún conector.
 *
 * Al terminar, el cerebro olvida la conversación y el contacto sintético se
 * borra con todo lo que colgó de él (conversación, mensajes, despachos,
 * citas de prueba): la simulación no deja rastro en la Bandeja ni en
 * Resultados.
 */

export const MAX_TURNOS = 10;
export const MAX_HISTORIAL = 40;
export const MAX_TEXTO = 2000;

export type LineaHistorial = { role: "customer" | "agent"; text: string };

export type Accion =
  | { type: "handoff"; reason: string | null }
  | { type: "stage"; from: string | null; to: string }
  | { type: "booking"; scheduledAt: string; durationMinutes: number; status: string };

export type TurnoSimulado = {
  customer: string;
  replies: string[];
  actions: Accion[];
  /** Por qué el cerebro no contestó, si no contestó (no recibió el despacho a tiempo, lo rechazó). */
  error: string | null;
  /** Tras un traspaso a una persona el agente ya no contesta: como en el CRM de verdad. */
  skipped?: "handoff";
};

export type EtapaPrueba = { id: string; nombre: string };

export type ResultadoSimulacion =
  | { ok: true; turns: TurnoSimulado[] }
  | { ok: false; code: "sin_cerebro"; detalle: string };

const DURACION_PRUEBA_MS = 30 * 60_000;
const sesiones = schema.labManualSession;

/** Un teléfono sintético que no es de nadie: el prefijo 52 000 no se asigna en México. */
function telefonoDePrueba(): string {
  return `52000${Math.floor(Math.random() * 1e8)
    .toString()
    .padStart(8, "0")}`;
}

async function crearConversacion(organizationId: string, contactName?: string, userId?: string) {
  const db = getDb();
  const phone = telefonoDePrueba();
  const contactId = newId("contact");
  const conversationId = newId("conversation");

  await db.transaction(async (tx) => {
    await tx.insert(schema.contact).values({
      id: contactId, organizationId, phone, waIdentity: phone,
      name: contactName?.trim() || "Cliente de prueba",
      archivedAt: new Date(),
    });
    await tx.insert(schema.conversation).values({
      id: conversationId, organizationId, contactId, isTest: true, aiEnabled: true,
    });
    if (userId) {
      await tx.insert(sesiones).values({
        conversationId, organizationId, userId, expiresAt: new Date(Date.now() + DURACION_PRUEBA_MS),
      });
      const [etapa] = await tx.select({ id: schema.pipelineStage.id })
        .from(schema.pipelineStage)
        .where(scoped(schema.pipelineStage.organizationId, organizationId, eq(schema.pipelineStage.kind, "open")))
        .orderBy(asc(schema.pipelineStage.position))
        .limit(1);
      if (etapa) {
        await tx.insert(schema.lead).values({
          id: newId("lead"), organizationId, contactId, stageId: etapa.id,
        });
      }
    }
  });
  return { conversationId, contactId };
}

async function borrarConversacion(organizationId: string, conversationId: string, contactId: string) {
  await olvidar(organizationId, conversationId, contactId);
  await getDb().delete(schema.contact)
    .where(scoped(schema.contact.organizationId, organizationId, eq(schema.contact.id, contactId)));
}

export async function simular(input: {
  organizationId: string;
  turns: string[];
  history: LineaHistorial[];
  contactName?: string;
}): Promise<ResultadoSimulacion> {
  if (!leerConfigDespacho().active) {
    return {
      ok: false,
      code: "sin_cerebro",
      detalle:
        "No hay un agente conectado: la simulación prueba al cerebro que contesta a tus clientes (Nea u otro).",
    };
  }

  const db = getDb();
  const { organizationId } = input;
  const { conversationId, contactId } = await crearConversacion(organizationId, input.contactName);
  try {
    const inicio = Date.now() - (input.history.length + 1) * 60_000;
    for (const [i, linea] of input.history.entries()) {
      const at = new Date(inicio + i * 60_000);
      const delCliente = linea.role === "customer";
      await db.insert(schema.message).values({
        id: newId("message"),
        organizationId,
        conversationId,
        direction: delCliente ? "in" : "out",
        type: "text",
        text: linea.text,
        status: delCliente ? "delivered" : "sent",
        ...(delCliente ? {} : { aiGenerated: true, origin: "ai" as const }),
        waTimestamp: at,
        createdAt: at,
      });
    }
    const turns: TurnoSimulado[] = [];
    for (const linea of input.turns) {
      const turno = await simularTurno(organizationId, conversationId, contactId, linea);
      turns.push(turno);
      if (turno.error) break;
    }
    return { ok: true, turns };
  } finally {
    await borrarConversacion(organizationId, conversationId, contactId)
      .catch((err) => console.error("[simular] no se pudo borrar el contacto de prueba:", err));
  }
}

async function simularTurno(
  organizationId: string, conversationId: string, contactId: string, linea: string,
): Promise<TurnoSimulado> {
  const db = getDb();
  const hilo = scoped(schema.conversation.organizationId, organizationId, eq(schema.conversation.id, conversationId));
  const [conv] = await db.select({ handoffAt: schema.conversation.handoffAt })
    .from(schema.conversation).where(hilo).limit(1);
  if (conv?.handoffAt) {
    return { customer: linea, replies: [], actions: [], error: null, skipped: "handoff" };
  }

  const desde = new Date();
  const messageId = newId("message");
  await db.insert(schema.message).values({
    id: messageId,
    organizationId,
    conversationId,
    direction: "in",
    type: "text",
    text: linea,
    status: "delivered",
    waTimestamp: desde,
  });
  await db.update(schema.conversation)
    .set({ lastInboundAt: desde, lastMessageAt: desde, updatedAt: desde })
    .where(hilo);

  const error = await turnoPorDespacho(organizationId, conversationId, messageId, desde);
  return { customer: linea, ...(await loQuePaso(organizationId, conversationId, contactId, desde)), error };
}

export async function probarManual(
  organizationId: string, userId: string, message: string, conversationId?: string,
): Promise<{ conversationId: string; etapa: EtapaPrueba | null; turno: TurnoSimulado } | null> {
  const db = getDb();
  let hilo: { conversationId: string; contactId: string };
  if (conversationId) {
    const now = new Date();
    const [renovada] = await db.update(sesiones)
      .set({ expiresAt: new Date(now.getTime() + DURACION_PRUEBA_MS) })
      .where(scoped(sesiones.organizationId, organizationId,
        eq(sesiones.userId, userId), eq(sesiones.conversationId, conversationId), gt(sesiones.expiresAt, now)))
      .returning({ conversationId: sesiones.conversationId });
    if (!renovada) return null;

    const [conv] = await db.select({ contactId: schema.conversation.contactId }).from(schema.conversation)
      .where(scoped(schema.conversation.organizationId, organizationId,
        eq(schema.conversation.id, renovada.conversationId), eq(schema.conversation.isTest, true)))
      .limit(1);
    if (!conv) return null;
    hilo = { conversationId, contactId: conv.contactId };
  } else {
    hilo = await crearConversacion(organizationId, "Cliente de prueba manual", userId);
  }

  const turno = await simularTurno(organizationId, hilo.conversationId, hilo.contactId, message);
  const [etapa] = await db.select({ id: schema.pipelineStage.id, nombre: schema.pipelineStage.name })
    .from(schema.lead)
    .innerJoin(schema.pipelineStage, eq(schema.lead.stageId, schema.pipelineStage.id))
    .where(scoped(schema.lead.organizationId, organizationId, eq(schema.lead.contactId, hilo.contactId)))
    .limit(1);
  return { conversationId: hilo.conversationId, etapa: etapa ?? null, turno };
}

function sesionesConContacto() {
  return getDb().select({
    conversationId: sesiones.conversationId,
    organizationId: sesiones.organizationId,
    contactId: schema.conversation.contactId,
  }).from(sesiones).innerJoin(schema.conversation, and(
    eq(schema.conversation.id, sesiones.conversationId),
    eq(schema.conversation.organizationId, sesiones.organizationId),
    eq(schema.conversation.isTest, true),
  ));
}

export async function terminarPruebaManual(organizationId: string, userId: string, conversationId: string) {
  const query = sesionesConContacto();
  const [sesion] = await query.where(scoped(sesiones.organizationId, organizationId,
    eq(sesiones.userId, userId), eq(sesiones.conversationId, conversationId))).limit(1);
  if (sesion) await borrarConversacion(organizationId, sesion.conversationId, sesion.contactId);
}

let barrido: ReturnType<typeof setInterval> | undefined;

export function iniciarLimpiezaPruebasManuales(): void {
  if (barrido) return;
  async function limpiar() {
    const query = sesionesConContacto();
    const vencidas = await query.where(lte(sesiones.expiresAt, new Date())).limit(50);
    for (const sesion of vencidas) {
      await borrarConversacion(sesion.organizationId, sesion.conversationId, sesion.contactId)
        .catch((err) => console.error("[lab] No se pudo borrar una prueba vencida:", err));
    }
  }
  const revisar = () => void limpiar().catch((err) => console.error("[lab] Limpieza de pruebas manuales:", err));
  barrido = setInterval(revisar, 5 * 60_000);
  barrido.unref();
  revisar();
}

/** Lo que el agente hizo desde `desde`: sus mensajes, el traspaso, la etapa y la cita. */
async function loQuePaso(
  organizationId: string,
  conversationId: string,
  contactId: string,
  desde: Date
): Promise<{ replies: string[]; actions: Accion[] }> {
  const db = getDb();
  const salientes = await db
    .select({ text: schema.message.text, type: schema.message.type })
    .from(schema.message)
    .where(
      scoped(
        schema.message.organizationId,
        organizationId,
        eq(schema.message.conversationId, conversationId),
        eq(schema.message.direction, "out"),
        gt(schema.message.createdAt, desde)
      )
    )
    .orderBy(asc(schema.message.createdAt));
  const replies = salientes.map((m) => m.text ?? `[${m.type}]`);

  const actions: Accion[] = [];
  const [conv] = await db
    .select({ handoffAt: schema.conversation.handoffAt, handoffReason: schema.conversation.handoffReason })
    .from(schema.conversation)
    .where(eq(schema.conversation.id, conversationId))
    .limit(1);
  if (conv?.handoffAt && conv.handoffAt > desde) {
    actions.push({ type: "handoff", reason: conv.handoffReason });
  }

  const etapas = await db
    .select({ from: schema.leadStageEvent.fromStageName, to: schema.leadStageEvent.toStageName })
    .from(schema.leadStageEvent)
    .where(
      and(
        eq(schema.leadStageEvent.organizationId, organizationId),
        eq(schema.leadStageEvent.contactId, contactId),
        gt(schema.leadStageEvent.occurredAt, desde)
      )
    )
    .orderBy(asc(schema.leadStageEvent.occurredAt), asc(schema.leadStageEvent.createdAt));
  for (const e of etapas) actions.push({ type: "stage", from: e.from, to: e.to });

  const citas = await db
    .select({
      scheduledAt: schema.booking.scheduledAt,
      durationMinutes: schema.booking.durationMinutes,
      status: schema.booking.status,
    })
    .from(schema.booking)
    .where(
      and(
        eq(schema.booking.organizationId, organizationId),
        eq(schema.booking.contactId, contactId),
        gt(schema.booking.createdAt, desde)
      )
    );
  for (const c of citas) {
    actions.push({
      type: "booking",
      scheduledAt: c.scheduledAt.toISOString(),
      durationMinutes: c.durationMinutes,
      status: c.status,
    });
  }
  return { replies, actions };
}
