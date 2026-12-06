"use client";

import { useEffect, useRef, useState } from "react";

export function SyncExport({ onClose }: { onClose: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeButton.current?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      if (event.key !== "Tab") return;
      const elements = panel.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)");
      if (!elements?.length) return;
      const first = elements[0], last = elements[elements.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", key);
    return () => { controller.current?.abort(); document.removeEventListener("keydown", key); previous?.focus(); };
  }, [onClose]);

  async function prepare() {
    if (controller.current) return;
    const request = new AbortController(); controller.current = request;
    setBusy(true); setFile(null); setError(""); setMessage("");
    try {
      const response = await fetch("/api/sync/export", { credentials: "same-origin", cache: "no-store", signal: request.signal });
      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error || "No se pudo exportar.");
      }
      const blob = await response.blob();
      const header = await blob.slice(0, 16).text();
      if (header !== "SQLite format 3\u0000") throw new Error("El servidor no devolvió un archivo SQLite válido.");
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      setFile(new File([blob], `monster-web-${stamp}.sqlite`, { type: "application/octet-stream" }));
      setMessage("Archivo preparado. Incluye los datos guardados hasta este momento.");
    } catch (err) {
      if (!request.signal.aborted) setError(err instanceof Error ? err.message : "No se pudo preparar el archivo.");
    } finally { controller.current = null; setBusy(false); }
  }

  async function share() {
    if (!file || sharing) return;
    setError("");
    if (!navigator.canShare?.({ files: [file] })) {
      setMessage("Este navegador no permite compartir este archivo. Descárgalo y envíalo desde Archivos → Compartir → Bluetooth.");
      return;
    }
    setSharing(true);
    try {
      await navigator.share({ files: [file] });
      setMessage("Archivo entregado al menú de compartir. Comprueba la recepción en Windows y luego impórtalo en el kiosco.");
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") setMessage("Envío cancelado. Puedes compartir de nuevo o descargar el archivo.");
      else setError("No se pudo compartir. Descarga el archivo y envíalo desde Archivos por Bluetooth.");
    } finally { setSharing(false); }
  }

  function download() {
    if (!file) return;
    const url = URL.createObjectURL(file);
    const link = document.createElement("a"); link.href = url; link.download = file.name;
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    setMessage("Descarga solicitada. Abre el archivo en Descargas y elige Compartir → Bluetooth.");
  }

  return <div className="modal-layer" role="dialog" aria-modal="true" aria-labelledby="sync-title">
    <button className="modal-scrim" aria-label="Cerrar exportación" onClick={onClose}/>
    <section className="simple-modal sync-export-modal" ref={panel}>
      <header><div><span className="modal-kicker">KIOSCO SIN INTERNET</span><h2 id="sync-title">Exportar registros</h2><p>Lleva los clientes, códigos e ingresos al ministick de Windows.</p></div><button ref={closeButton} className="close-button" aria-label="Cerrar" onClick={onClose}>×</button></header>
      <ol className="sync-instructions"><li>En Windows, abre Bluetooth y elige <strong>Recibir un archivo</strong>.</li><li>Prepara el archivo y pulsa <strong>Compartir</strong>. En Android, selecciona Bluetooth y el ministick.</li><li>En el kiosco, importa el archivo recibido usando la opción de <strong>combinar registros</strong>.</li></ol>
      <p className="sync-note">El kiosco debe tener la importación compatible con este formato. Reemplazar su base borraría los ingresos locales. Si Bluetooth no aparece, descarga el archivo y compártelo desde Archivos.</p>
      <button className="confirm-visit" disabled={busy || sharing} onClick={()=>void prepare()}>{busy ? "Preparando archivo…" : file ? "Preparar archivo actualizado" : "Preparar exportación"}</button>
      {file && <><p className="sync-file">{file.name}<br/>{(file.size / 1024 / 1024).toFixed(2)} MB · SQLite</p><div className="sync-actions"><button className="primary-button" disabled={sharing} onClick={()=>void share()}>{sharing ? "Compartiendo…" : "Compartir"}</button><button className="primary-button" disabled={sharing} onClick={download}>Descargar archivo</button></div></>}
      <p role="status" aria-live="polite">{message}</p>{error && <p className="form-error" role="alert">{error}</p>}
    </section>
  </div>;
}
