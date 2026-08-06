'use client';

import * as React from 'react';

import {
  type MvpGenerateInput,
  type MvpJobSnapshot,
  createMvpJob,
  fetchMvpJob,
  isMvpJobTerminal,
} from '@/lib/mvp/api';

export type MvpGenerationPhase = 'idle' | 'creating' | 'running' | 'success' | 'error';

const POLL_INTERVAL_MS = 1200;

function waitForNextPoll(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, POLL_INTERVAL_MS);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function useMvpGeneration() {
  const [phase, setPhase] = React.useState<MvpGenerationPhase>('idle');
  const [snapshot, setSnapshot] = React.useState<MvpJobSnapshot | null>(null);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const controllerRef = React.useRef<AbortController | null>(null);

  React.useEffect(
    () => () => {
      controllerRef.current?.abort();
      controllerRef.current = null;
    },
    []
  );

  const reset = React.useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setPhase('idle');
    setSnapshot(null);
    setErrorMessage(null);
  }, []);

  const start = React.useCallback(async (input: MvpGenerateInput) => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setPhase('creating');
    setSnapshot(null);
    setErrorMessage(null);

    try {
      const created = await createMvpJob(input, controller.signal);
      if (controller.signal.aborted) return;
      setPhase('running');

      while (!controller.signal.aborted) {
        const next = await fetchMvpJob(created.job_id, controller.signal);
        if (controller.signal.aborted) return;
        setSnapshot(next);

        if (isMvpJobTerminal(next.status)) {
          if (next.status === 'failed') {
            setErrorMessage(next.error ?? '生成失败，请检查 API Key 或稍后重试。');
            setPhase('error');
          } else if (!next.output_url) {
            setErrorMessage('任务已完成，但服务端没有返回结果图片。');
            setPhase('error');
          } else {
            setPhase('success');
          }
          return;
        }

        await waitForNextPoll(controller.signal);
      }
    } catch (error) {
      if ((error as { name?: string }).name === 'AbortError') return;
      setErrorMessage(error instanceof Error ? error.message : String(error));
      setPhase('error');
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  }, []);

  return {
    phase,
    snapshot,
    errorMessage,
    start,
    reset,
  };
}
