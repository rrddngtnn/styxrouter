import { translate, type Language } from '../lib/preferences-core.ts';
import { CheckCircle2, CircleHelp, XCircle } from 'lucide-react';
import { decodeUpstreamError } from '../lib/error-decoder.ts';
import './inference-summary.css';

export type InferenceResult = { ok?: boolean; status?: string; output?: string; finishReason?: string; usage?: Record<string, number> | null; httpStatus?: number; observedAt?: string; error?: string; model?: string };

export function InferenceSummary({ result, language, locale, provider, onDetails }: { result: InferenceResult; language: Language; locale: string; provider?: string; onDetails: () => void }) {
 const t = (key: string) => translate(language, key);
 const status = result.status === 'success' ? 'success' : result.status === 'failed' ? 'failed' : 'unknown';
 const label = status === 'success' ? (t('Success')) : status === 'failed' ? (t('Failed')) : (t('Unknown'));
 const Icon = status === 'success' ? CheckCircle2 : status === 'failed' ? XCircle : CircleHelp;
 const date = result.observedAt && /(?:Z|[+-]\d{2}:\d{2})$/.test(result.observedAt) ? new Date(result.observedAt) : null;
 const valid = date && Number.isFinite(date.getTime());
 const zone = new Intl.DateTimeFormat(locale).resolvedOptions().timeZone;
 const short = valid ? new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(date) : (t('Time unavailable'));
 const clock = valid ? new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date) : '';
 const full = valid ? `${new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeStyle: 'long' }).format(date)} · ${zone}` : '';
 const reason = status === 'failed' ? errorTitle(result.error, provider, language, result.httpStatus) : '';
 const hasDetails = !!(result.error || result.model || result.httpStatus != null || result.output || result.finishReason || result.usage);
 return <div className="inference-summary" role="status">
  <div className="inference-summary-heading"><span>{t('Last model test')}</span><span className={`inference-summary-status ${status === 'success' ? 'ok' : status === 'failed' ? 'bad' : 'muted'}`}><Icon size={14} aria-hidden="true" />{label}</span></div>
  {valid ? <details className="inference-summary-time"><summary title={full} aria-label={full}><time dateTime={date.toISOString()}><span>{short}</span><span>{clock}</span></time></summary><span>{full}</span></details> : <span className="inference-summary-time muted">{short}</span>}
  {reason && <span className="inference-summary-reason">{reason}</span>}
  {hasDetails && <button type="button" className="btn-ghost inference-summary-details" aria-label={t('Open test details')} onClick={onDetails}>{t('Details')}</button>}
 </div>;
}

export function errorTitle(error: string | undefined, provider: string | undefined, language: Language, httpStatus?: number) {
 if (/\btimeout\b|timed out/i.test(error ?? '')) return translate(language, 'Request timed out');
 const code = error?.match(/^(?:HTTP\s+|\[)?([45]\d\d)\b/i)?.[1];
 const status = httpStatus ?? (code ? Number(code) : undefined);
 const decoded = decodeUpstreamError({ provider, status, error });
 if (!decoded) return '';
 if (decoded.code === 'UPSTREAM_5XX_UNAVAILABLE') return translate(language, 'Upstream server error (HTTP {status})', { status: status! });
 if (decoded.code === 'UPSTREAM_GENERIC_ERROR' && status) return translate(language, 'Upstream request failed (HTTP {status})', { status });
 return translate(language, decoded.title);
}

// Suppress the entire diagnostic when it contains credential material, including in tooltips.
export function diagnosticText(text: string | undefined, language: Language) {
 if (!text) return text;
 return /\b(?:bearer|basic)\s+\S+|(?:api[-_ ]?key|token|authorization|password|secret)["']?\s*[:=]\s*\S+|\b(?:sk-|ghp_|xox[baprs]-|eyJ|AIza)\S+|[A-Za-z0-9_-]{32,}/i.test(text)
  ? translate(language, 'Sensitive details hidden') : text;
}
