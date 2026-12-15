import React, { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { apiRequest } from '../lib/api';

const GO_FILES = [
  { id: 'migrations/001_init.sql', label: '001_init.sql (PostgreSQL + Slots)' },
  { id: 'internal/models/models.go', label: 'models.go (PackRule + Selections)' },
  { id: 'internal/service/inventory_service.go', label: 'inventory_service.go (Reglas + FEFO)' },
  { id: 'internal/handler/handlers.go', label: 'handlers.go (API REST)' },
  { id: 'cmd/api/main.go', label: 'main.go (Chi + /api/v1)' },
  { id: 'Dockerfile', label: 'Dockerfile (Multi-stage)' },
  { id: 'docker-compose.yml', label: 'docker-compose.yml' },
  { id: 'README.md', label: 'README.md (Deploy GCP)' },
];

export const ArchitectureView: React.FC = () => {
  const [selectedFile, setSelectedFile] = useState(GO_FILES[0].id);
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    apiRequest<{ file: string; content: string }>(
      `/api/architecture/files?file=${encodeURIComponent(selectedFile)}`
    )
      .then((res) => {
        if (active) setContent(res.content);
      })
      .catch(() => {
        if (active) setContent('// Error cargando archivo');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedFile]);

  const handleCopy = async () => {
    if (!content) return;
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard blocked in restricted browser contexts
    }
  };

  return (
    <div className="space-y-6">
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="flex h-full flex-col rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="border-b border-slate-100 pb-2.5 text-sm font-semibold text-slate-900">
            1. Reglas Unificadas (SKU + Marca)
          </h3>
          <p className="mt-3 text-xs leading-relaxed text-slate-600">
            La tabla <code className="font-mono">pack_rules</code> soporta tanto un <code className="font-mono">sku_id</code> fijo (sabor y gramaje exactos) como cuotas por <code className="font-mono">brand</code>/<code className="font-mono">category</code>, con surtido automático FEFO.
          </p>
        </div>

        <div className="flex h-full flex-col rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="border-b border-slate-100 pb-2.5 text-sm font-semibold text-slate-900">
            2. Worker Expiración + Locking
          </h3>
          <p className="mt-3 text-xs leading-relaxed text-slate-600">
            Una goroutine en Go libera cada 60s reservas <code className="font-mono">pendiente_pago</code> vencidas usando <code className="font-mono">FOR UPDATE SKIP LOCKED</code>, parametrizado desde <code className="font-mono">system_settings</code>.
          </p>
        </div>

        <div className="flex h-full flex-col rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="border-b border-slate-100 pb-2.5 text-sm font-semibold text-slate-900">
            3. Endpoints REST v1
          </h3>
          <ul className="mt-3 space-y-1 font-mono text-[11px] text-slate-700">
            <li>POST /api/v1/orders/reserve</li>
            <li>GET /api/v1/dashboard/metrics</li>
            <li>GET|PATCH /api/v1/settings</li>
            <li>GET /api/v1/movements · PATCH /api/orders/:id/picking</li>
            <li>GET|POST|DELETE /api/v1/team</li>
          </ul>
        </div>
      </section>

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-col gap-3 border-b border-slate-200 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="overflow-x-auto pb-1 sm:pb-0">
            <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              {GO_FILES.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setSelectedFile(f.id)}
                  className={`h-9 rounded-md px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    selectedFile === f.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copied ? 'Copiado' : 'Copiar archivo'}</span>
          </button>
        </div>

        <pre className="max-h-[560px] overflow-auto bg-slate-950 p-5 font-mono text-xs leading-relaxed text-slate-100">
          {loading ? 'Cargando código fuente...' : content}
        </pre>
      </section>
    </div>
  );
};
