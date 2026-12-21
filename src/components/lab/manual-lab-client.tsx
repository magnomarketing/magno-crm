"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { FlaskConical, RotateCcw, Send } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { Accion, EtapaPrueba, TurnoSimulado } from "@/server/lab/simular";

type Correction = {
  id: string;
  question: string;
  reply: string;
  expected: string;
  createdAt: string;
};

type Draft = Omit<Correction, "createdAt">;

const CORRECCIONES = "/api/lab/manual/correcciones";
const MANUAL = "/api/lab/manual";

function textoAccion(action: Accion): string {
  if (action.type === "stage") return action.from ? action.from + " → " + action.to : action.to;
  if (action.type === "handoff") {
    return action.reason === "error" || action.reason === "sin_respuesta"
      ? "El agente no pudo completar el turno y pasó el caso a una persona."
      : "Pasó el caso a una persona";
  }
  return "Registró una cita de prueba";
}

export function ManualLabClient({ agentName }: { agentName: string }) {
  const [turns, setTurns] = useState<TurnoSimulado[]>([]);
  const [conversationId, setConversationId] = useState<string>();
  const [etapa, setEtapa] = useState<EtapaPrueba | null>(null);
  const [resetting, setResetting] = useState(false);
  const [question, setQuestion] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [corrections, setCorrections] = useState<Correction[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [correctionMessage, setCorrectionMessage] = useState("");
  const endOfChat = useRef<HTMLDivElement>(null);
  const handedOff = turns.some((turn) => turn.actions.some((action) => action.type === "handoff"));

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(CORRECCIONES, { signal: controller.signal });
        if (!response.ok) throw new Error("No se pudieron cargar las correcciones.");
        const data = (await response.json()) as { corrections: Correction[] };
        if (!controller.signal.aborted) {
          setCorrections((current) => [
            ...current, ...data.corrections.filter((correction) => !current.some((item) => item.id === correction.id)),
          ]);
        }
      } catch {
        if (!controller.signal.aborted) setCorrectionMessage("No se pudieron cargar las correcciones.");
      }
    }
    void load();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (turns.length) endOfChat.current?.scrollIntoView({ block: "nearest" });
  }, [turns.length]);

  useEffect(() => {
    if (draft?.id) document.getElementById("manual-expected")?.focus();
  }, [draft?.id]);

  async function reset() {
    setError("");
    setResetting(true);
    try {
      if (conversationId) {
        const response = await fetch(MANUAL, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ conversationId }),
        });
        if (!response.ok) throw new Error("No se pudo cerrar la prueba. Inténtalo de nuevo.");
      }
      setConversationId(undefined);
      setTurns([]);
      setEtapa(null);
      setQuestion("");
      setDraft(null);
      setCorrectionMessage("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo cerrar la prueba.");
    } finally {
      setResetting(false);
    }
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending || resetting || handedOff || !question.trim()) return;
    setSending(true);
    setError("");

    try {
      const result = await fetch(MANUAL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: question.trim(), conversationId }),
      });
      const data = (await result.json()) as {
        conversationId?: string; turno?: TurnoSimulado; etapa?: EtapaPrueba | null; error?: { message?: string };
      };
      const turn = data.turno;
      if (!result.ok || !turn || !data.conversationId) {
        throw new Error(data.error?.message ?? "No se pudo completar el turno de prueba.");
      }
      setConversationId(data.conversationId);
      setTurns((current) => [...current, turn]);
      setEtapa(data.etapa ?? null);
      setQuestion("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo completar el turno de prueba.");
    } finally {
      setSending(false);
    }
  }

  function prepareCorrection(turn: TurnoSimulado) {
    setCorrectionMessage("");
    setDraft({
      id: crypto.randomUUID(),
      question: turn.customer,
      reply: turn.replies.join("\n\n").slice(0, 6000),
      expected: "",
    });
  }

  async function saveCorrection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !draft?.expected.trim()) return;
    setSaving(true);
    setCorrectionMessage("");
    try {
      const response = await fetch(CORRECCIONES, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      const data = (await response.json()) as { correction?: Correction; error?: { message?: string } };
      const correction = data.correction;
      if (!response.ok || !correction) {
        throw new Error(data.error?.message ?? "No se pudo guardar la corrección.");
      }
      setCorrections((current) => [correction, ...current.filter((item) => item.id !== correction.id)]);
      setDraft(null);
      setCorrectionMessage("Corrección guardada.");
    } catch (e) {
      setCorrectionMessage(e instanceof Error ? e.message : "No se pudo guardar la corrección.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="h-full overflow-y-auto p-4 sm:p-6">
      <div className="mx-auto max-w-6xl space-y-5">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-2xl font-semibold">
              <FlaskConical aria-hidden className="size-5 text-brand-text" />
              Prueba manual
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">Chatea con {agentName} en el entorno de prueba.</p>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={reset} disabled={sending || saving || resetting}>
            <RotateCcw aria-hidden className="size-4" />
            Nueva prueba
          </Button>
        </header>

        <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,22rem)]">
          <section aria-label="Conversación de prueba" className="min-w-0 rounded-xl border bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 sm:px-5">
              <h2 className="font-semibold">{agentName}</h2>
              {etapa && <Badge variant="secondary">Etapa: {etapa.nombre}</Badge>}
            </div>
            <div role="log" aria-live="polite" className="min-h-48 max-h-[48vh] space-y-5 overflow-y-auto p-4 sm:p-5">
              {!turns.length && (
                <p className="my-10 text-center text-sm text-muted-foreground">Escribe como si fueras un prospecto.</p>
              )}
              {turns.map((turn, index) => (
                <article key={index} className="flex min-w-0 flex-col items-start gap-2">
                  <div className="max-w-[90%] self-end">
                    <p className="mb-1 text-right text-xs text-muted-foreground">Tú</p>
                    <p className="whitespace-pre-wrap break-words rounded-xl bg-accent px-3 py-2 text-sm">{turn.customer}</p>
                  </div>
                  {turn.replies.map((reply, replyIndex) => (
                    <div key={replyIndex} className="max-w-[95%]">
                      <p className="mb-1 text-xs text-muted-foreground">{agentName}</p>
                      <p className="whitespace-pre-wrap break-words rounded-xl border bg-subtle px-3 py-2 text-sm">{reply}</p>
                    </div>
                  ))}
                  {turn.actions.map((action, actionIndex) => (
                    <p key={actionIndex} className="break-words rounded-md bg-brand-tint px-2.5 py-1.5 text-xs text-brand-text">
                      {action.type === "stage" ? "Cambio de etapa: " : ""}{textoAccion(action)}
                    </p>
                  ))}
                  {turn.error && (
                    <p className="text-sm text-destructive">El agente no completó este turno.</p>
                  )}
                  {turn.replies.length > 0 && (
                    <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={() => prepareCorrection(turn)}>
                      Corregir respuesta
                    </Button>
                  )}
                </article>
              ))}
              {sending && <p className="text-sm text-muted-foreground">{agentName} está respondiendo…</p>}
              <div ref={endOfChat} />
            </div>
            <form onSubmit={send} className="space-y-2 border-t p-4 sm:px-5">
              {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
              {handedOff ? (
                <p className="text-sm text-muted-foreground">El agente pasó esta prueba a una persona. Inicia una nueva para continuar.</p>
              ) : (
                <>
                  <Label htmlFor="manual-question">Mensaje de prueba</Label>
                  <Textarea
                    id="manual-question"
                    rows={3}
                    maxLength={2000}
                    value={question}
                    disabled={sending || resetting}
                    onChange={(event) => setQuestion(event.target.value)}
                  />
                  <div className="flex justify-end">
                    <Button type="submit" size="sm" disabled={sending || resetting || !question.trim()}>
                      <Send aria-hidden className="size-4" />
                      {sending ? "Enviando…" : "Enviar"}
                    </Button>
                  </div>
                </>
              )}
            </form>
          </section>

          <aside aria-label="Correcciones del Laboratorio" className="min-w-0 rounded-xl border bg-card p-4 sm:p-5">
            <h2 className="font-semibold">Correcciones</h2>
            <p className="mt-1 text-sm text-muted-foreground">Guarda qué esperabas que respondiera el agente.</p>
            {draft && (
              <form onSubmit={saveCorrection} className="mt-4 space-y-2 rounded-lg border p-3">
                <p className="break-words text-xs text-muted-foreground">{draft.question}</p>
                <Label htmlFor="manual-expected">Respuesta esperada</Label>
                <Textarea
                  id="manual-expected"
                  value={draft.expected}
                  onChange={(event) => setDraft({ ...draft, expected: event.target.value })}
                  rows={4}
                  maxLength={4000}
                  disabled={saving}
                />
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" size="sm" disabled={saving || !draft.expected.trim()}>
                    {saving ? "Guardando…" : "Guardar corrección"}
                  </Button>
                  <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => setDraft(null)}>
                    Cancelar
                  </Button>
                </div>
              </form>
            )}
            {correctionMessage && <p role="status" className="mt-3 text-sm">{correctionMessage}</p>}
            <ul className="mt-4 max-h-[58vh] space-y-2 overflow-y-auto">
              {corrections.map((item) => (
                <li key={item.id} className="rounded-lg border p-3 text-sm">
                  <details>
                    <summary className="cursor-pointer break-words font-medium">{item.question}</summary>
                    <p className="mt-2 whitespace-pre-wrap break-words text-muted-foreground">
                      <strong>Respuesta de {agentName}</strong>{"\n"}{item.reply}
                    </p>
                    <p className="mt-2 whitespace-pre-wrap break-words">
                      <strong>Corrección</strong>{"\n"}{item.expected}
                    </p>
                  </details>
                </li>
              ))}
            </ul>
          </aside>
        </div>
      </div>
    </main>
  );
}
