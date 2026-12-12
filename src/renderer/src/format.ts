// Formatação de horas e datas no estilo da Steam, em português.
import type { Api } from '@shared/types';

declare global {
  interface Window { api: Api }
}
export const api = (): Api => window.api;

export function formatHours(seconds: number): string {
  if (seconds <= 0) return 'Nunca jogado';
  const h = seconds / 3600;
  if (h < 1) return `${Math.max(1, Math.round(seconds / 60))} min`;
  return `${h < 10 ? h.toFixed(1).replace('.', ',') : Math.round(h).toLocaleString('pt-BR')} h`;
}

export function formatLastPlayed(ms: number | null): string {
  if (!ms) return 'Nunca';
  const d = new Date(ms);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diff = Math.floor((today.getTime() - new Date(d).setHours(0, 0, 0, 0)) / 86400000);
  if (diff <= 0) return 'Hoje';
  if (diff === 1) return 'Ontem';
  if (diff < 7) return `${diff} dias atrás`;
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}

export function imgUrl(path: string | null): string | null {
  if (!path) return null;
  if (/^https?:/i.test(path)) return path;
  return `niwimg://f/${encodeURIComponent(path)}`;
}
