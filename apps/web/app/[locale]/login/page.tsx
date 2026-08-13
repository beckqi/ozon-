'use client';

import { LockKeyhole, LogIn, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { useLocale } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import * as React from 'react';

type LoginResult = { detail?: string; authenticated?: boolean; registration_enabled?: boolean };

function safeNext(value: string | null, locale: string): string {
  if (!value || !value.startsWith('/') || value.startsWith('//')) {
    return locale === 'zh' ? '/dashboard' : `/${locale}/dashboard`;
  }
  return value;
}

export default function LoginPage() {
  const locale = useLocale();
  const searchParams = useSearchParams();
  const [username, setUsername] = React.useState('admin');
  const [password, setPassword] = React.useState('');
  const [error, setError] = React.useState('');
  const [pending, setPending] = React.useState(false);
  const [registrationEnabled, setRegistrationEnabled] = React.useState(false);

  const next = safeNext(searchParams.get('next'), locale);

  React.useEffect(() => {
    void fetch('/api/auth/status')
      .then((response) => response.json() as Promise<LoginResult>)
      .then((body) => setRegistrationEnabled(Boolean(body.registration_enabled)))
      .catch(() => setRegistrationEnabled(false));
  }, []);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError('');
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const body = (await response.json().catch(() => ({}))) as LoginResult;
      if (!response.ok || !body.authenticated) {
        setError(body.detail || '登录失败，请检查账号和密码。');
        return;
      }
      // Use the browser's current origin. Next's local dev proxy can otherwise
      // switch 127.0.0.1 to localhost, which would drop a host-only session
      // cookie immediately after a successful login.
      window.location.assign(next);
    } catch {
      setError('无法连接服务器，请稍后重试。');
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="grid min-h-screen place-items-center bg-ink-base px-5 py-10">
      <section className="w-full max-w-md rounded-2xl border border-border-subtle bg-surface-01 p-7 shadow-2xl shadow-black/30">
        <div className="mb-7 flex items-start gap-4">
          <span className="grid h-11 w-11 place-items-center rounded-xl bg-accent text-white">
            <ShieldCheck className="h-6 w-6" aria-hidden="true" />
          </span>
          <div>
            <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-ink-faint">Viskit Studio</p>
            <h1 className="mt-1 text-xl font-semibold text-ink-primary">登录你的工作台</h1>
            <p className="mt-1 text-sm leading-6 text-ink-muted">保护图片生成额度、项目数据和 API 配置。</p>
          </div>
        </div>

        <form className="space-y-4" onSubmit={submit}>
          <label className="block text-sm font-medium text-ink-primary">
            用户名
            <input
              autoComplete="username"
              className="mt-2 w-full rounded-lg border border-border-subtle bg-ink-base px-3 py-2.5 text-sm outline-none ring-accent transition focus:ring-2"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              required
            />
          </label>
          <label className="block text-sm font-medium text-ink-primary">
            密码
            <div className="relative mt-2">
              <LockKeyhole className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" aria-hidden="true" />
              <input
                autoComplete="current-password"
                className="w-full rounded-lg border border-border-subtle bg-ink-base py-2.5 pl-10 pr-3 text-sm outline-none ring-accent transition focus:ring-2"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
            </div>
          </label>
          {error ? <p role="alert" className="rounded-lg bg-red-500/10 px-3 py-2 text-sm text-red-300">{error}</p> : null}
          <button
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-white transition hover:brightness-110 disabled:cursor-wait disabled:opacity-60"
            disabled={pending}
            type="submit"
          >
            <LogIn className="h-4 w-4" aria-hidden="true" />
            {pending ? '正在验证…' : '登录工作台'}
          </button>
        </form>
        {registrationEnabled ? (
          <p className="mt-4 text-center text-sm text-ink-muted">
            还没有账号？{' '}
            <Link className="font-medium text-accent hover:underline" href="/register">
              注册账号
            </Link>
          </p>
        ) : null}

        <p className="mt-5 text-center text-xs leading-5 text-ink-faint">
          密码由服务器管理员在部署配置中设置，不会保存在浏览器中。
        </p>
      </section>
    </main>
  );
}
