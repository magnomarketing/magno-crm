import Link from "next/link";
import { redirect } from "next/navigation";
import { LabClient } from "@/components/lab/lab-client";
import { ManualLabClient } from "@/components/lab/manual-lab-client";
import { buttonVariants } from "@/components/ui/button";
import { canConfigure } from "@/lib/auth/roles";
import { getSessionOrNull } from "@/lib/auth/session";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";

export const dynamic = "force-dynamic";

export default async function LabPage({
  searchParams,
}: {
  searchParams: Promise<{ modo?: string }>;
}) {
  const session = await getSessionOrNull();
  if (!session) redirect("/login");

  const puedeProbar = canConfigure(session.role);
  const manual = (await searchParams).modo === "manual" && puedeProbar;
  let nombre = "Agente";
  if (manual) {
    const [perfil] = await getDb().select({ name: schema.agentProfile.name })
      .from(schema.agentProfile)
      .where(scoped(schema.agentProfile.organizationId, session.organizationId))
      .limit(1);
    nombre = perfil?.name || nombre;
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {puedeProbar && (
        <nav aria-label="Modos del Laboratorio" className="flex shrink-0 gap-2 border-b px-4 py-3 sm:px-6">
          <Link href="/lab" aria-current={!manual ? "page" : undefined}
            className={buttonVariants({ variant: manual ? "ghost" : "secondary", size: "sm" })}>
            Evaluaciones
          </Link>
          <Link href="/lab?modo=manual" aria-current={manual ? "page" : undefined}
            className={buttonVariants({ variant: manual ? "secondary" : "ghost", size: "sm" })}>
            Prueba manual
          </Link>
        </nav>
      )}
      <div className="min-h-0 flex-1">
        {manual ? <ManualLabClient agentName={nombre} /> : <LabClient />}
      </div>
    </div>
  );
}
