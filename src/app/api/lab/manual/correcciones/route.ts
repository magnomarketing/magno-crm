import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { apiError, parseBody, withAuth } from "@/lib/api";
import { canConfigure } from "@/lib/auth/roles";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";

export const dynamic = "force-dynamic";

const cuerpo = z.object({
  id: z.string().uuid(),
  question: z.string().trim().min(1).max(2000),
  reply: z.string().trim().min(1).max(6000),
  expected: z.string().trim().min(1).max(4000),
});

const correccion = schema.labManualCorrection;
const campos = {
  id: correccion.id,
  question: correccion.question,
  reply: correccion.reply,
  expected: correccion.expected,
  createdAt: correccion.createdAt,
};

export const GET = withAuth(async (session) => {
  if (!canConfigure(session.role)) {
    return apiError(403, "forbidden", "Se requiere permiso para configurar el agente");
  }
  const corrections = await getDb()
    .select(campos)
    .from(correccion)
    .where(scoped(correccion.organizationId, session.organizationId))
    .orderBy(desc(correccion.createdAt), desc(correccion.id))
    .limit(50);
  return Response.json({ corrections }, { headers: { "Cache-Control": "private, no-store" } });
});

export const POST = withAuth(async (session, req: Request) => {
  if (!canConfigure(session.role)) {
    return apiError(403, "forbidden", "Se requiere permiso para configurar el agente");
  }
  if (!req.headers.get("content-type")?.includes("application/json")) {
    return apiError(415, "invalid_content_type", "Envía JSON");
  }
  const body = await parseBody(req, cuerpo);
  if (!body.ok) return body.response;

  const db = getDb();
  const [created] = await db.insert(correccion)
    .values({ ...body.data, organizationId: session.organizationId, createdByUserId: session.userId })
    .onConflictDoNothing({ target: correccion.id })
    .returning(campos);
  if (created) return Response.json({ correction: created }, { status: 201 });

  const [existing] = await db.select(campos).from(correccion)
    .where(scoped(correccion.organizationId, session.organizationId, eq(correccion.id, body.data.id)))
    .limit(1);
  if (!existing) return apiError(409, "correction_conflict", "No se pudo guardar la corrección");
  return Response.json({ correction: existing });
});
