'use client';

import { LockKeyhole, ShieldCheck, UserPlus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import * as React from 'react';

type RegisterResult = { detail?: string; authenticated?: boolean; registration_enabled?: boolean };

export default function RegisterPage() {
  const router = useRouter();
  const [username, setUsername] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [confirmPassword, setConfirmPassword] = React.useState('');
  const [error, setError] = React.useState('');
  const [pending, setPending] = React.useState(false);
  const [ready, setReady] = React.useState(false);

  React.useEffect(() => {
    void fetch('/api/auth/status')
      .then((response) => response.json() as Promise<RegisterResult>)
      .then((body) => {
        if (!body.registration_enabled) router.replace('/login');
        else setReady(true);
      })
      .catch(() => router.replace('/login'));
  }, [router]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (password !== confirmPassword) {
      setError('两次输入的密码不一致');
      return;
    }
    setPending(true);
    setError('');
    try {
      const response = await fetch('/api/auth/register', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const body = (await response.json().catch(() => ({}))) as RegisterResult;
      if (!response.ok || !body.authenticated) {
        setError(body.detail || '注册失败，请稍后再试');
        return;
      }
      window.location.assign('/dashboard');
    } catch {
      setError('无法连接服务器，请稍后重试');
    } finally {
      setPending(false);
    }
  }

  if (!ready) return null;

  return (
    <main className="grid min-h-screen place-items-center bg-ink-base px-5 py-10">
      <section className="w-full max-w-md rounded-2xl border border-border-subtle bg-surface-01 p-7 shadow-2xl shadow-black/30">
        <div className="mb-7 flex items-start gap-4">
          <span className="grid h-11 w-11 place-items-center rounded-xl bg-accent text-white"><ShieldCheck className="h-6 w-6" /></span>
          <div>
            <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-ink-faint">Viskit Studio</p>
            <h1 className="mt-1 text-xl font-semibold text-ink-primary">创建工作台账号</h1>
            <p className="mt-1 text-sm leading-6 text-ink-muted">注册后即可进入图片创作工作台。</p>
          </div>
        </div>
        <form className="space-y-4" onSubmit={submit}>
          <label className="block text-sm font-medium text-ink-primary">用户名或邮箱
            <input autoComplete="username" className="mt-2 w-full rounded-lg border border-border-subtle bg-ink-base px-3 py-2.5 text-sm outline-none ring-accent focus:ring-2" value={username} onChange={(event) => setUsername(event.target.value)} required />
          </label>
          <label className="block text-sm font-medium text-ink-primary">密码（至少 8 位）
            <div className="relative mt-2"><LockKeyhole className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" /><input autoComplete="new-password" className="w-full rounded-lg border border-border-subtle bg-ink-base py-2.5 pl-10 pr-3 text-sm outline-none ring-accent focus:ring-2" type="password" minLength={8} value={password} onChange={(event) => setPassword(event.target.value)} required /></div>
          </label>
          <label className="block text-sm font-medium text-ink-primary">确认密码
            <input autoComplete="new-password" className="mt-2 w-full rounded-lg border border-border-subtle bg-ink-base px-3 py-2.5 text-sm outline-none ring-accent focus:ring-2" type="password" minLength={8} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} required />
          </label>
          {error ? <p role="alert" className="rounded-lg bg-red-500/10 px-3 py-2 text-sm text-red-300">{error}</p> : null}
          <button className="flex w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-white transition hover:brightness-110 disabled:cursor-wait disabled:opacity-60" disabled={pending} type="submit"><UserPlus className="h-4 w-4" />{pending ? '正在创建…' : '创建账号'}</button>
        </form>
        <p className="mt-5 text-center text-sm text-ink-muted">已有账号？ <Link className="font-medium text-accent hover:underline" href="/login">返回登录</Link></p>
      </section>
    </main>
  );
}
