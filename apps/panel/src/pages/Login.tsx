import { useTranslator } from "../lib/useTranslator.ts";
import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Lock } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "../lib/api.ts";
import { BrandMark } from "../components/BrandMark.tsx";

export function Login() {
  const tr = useTranslator();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const pending = useRef(false);
  const navigate = useNavigate();

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (pending.current || !password) return;
    pending.current = true;
    setError(null);
    setSubmitting(true);
    try {
      await api.post("/api/auth/login", { password });
      setPassword("");
      toast.success(tr("Signed in to StyxRouter"));
      navigate("/", { replace: true });
    } catch (err: unknown) {
      const msg = !(err instanceof ApiError) ? tr("Unable to connect. Check your connection and try again.")
        : err.status === 401 ? tr("Sign-in rejected. Check your management password and try again.")
        : err.status === 429 ? tr("Too many failed attempts. Try again later.")
        : tr("Sign-in unavailable. Check the server configuration or try again later.");
      setError(msg);
      toast.error(msg);
    } finally {
      pending.current = false;
      setSubmitting(false);
    }
  }

  return (
    <main className="login-page">
      <form className="login-card" onSubmit={onSubmit}>
        <div className="login-head">
          <BrandMark />
          <h1 className="sr-only">{tr("Management console")}</h1>
          <p className="muted" style={{ margin: "6px 0 0", fontSize: 14 }}>{tr("Sign in with your administrator passphrase to manage providers, routing, and keys.")}</p>
        </div>
        <label>
          <span>{tr("Management password")}</span>
          <input
            type="password"
            autoComplete="current-password"
            placeholder="••••••••••••"
            name="password"
            aria-invalid={error !== null}
            aria-describedby={error ? "login-error" : undefined}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </label>
        {error && <div className="error" id="login-error" role="alert">{error}</div>}
        <button type="submit" className="btn-add" disabled={submitting}>
          <Lock size={14} />
          <span>{submitting ? tr("Signing in…") : tr("Sign in")}</span>
        </button>
      </form>
    </main>
  );
}
