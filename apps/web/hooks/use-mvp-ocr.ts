'use client';

import * as React from 'react';

import { type MvpOcrSnapshot, type MvpStyleRecommendation, analyzeMvpImage } from '@/lib/mvp/api';

export type MvpOcrPhase = 'idle' | 'loading' | 'ready' | 'unavailable' | 'error';

export interface EditableOcrText {
  id: string;
  value: string;
}

export function useMvpOcr() {
  const [phase, setPhase] = React.useState<MvpOcrPhase>('idle');
  const [items, setItems] = React.useState<EditableOcrText[]>([]);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const [detectedCategory, setDetectedCategory] = React.useState('通用商品');
  const [styleRecommendations, setStyleRecommendations] = React.useState<MvpStyleRecommendation[]>(
    []
  );
  const controllerRef = React.useRef<AbortController | null>(null);
  const nextIdRef = React.useRef(1);

  React.useEffect(
    () => () => {
      controllerRef.current?.abort();
    },
    []
  );

  const analyze = React.useCallback(async (image: File) => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setPhase('loading');
    setItems([]);
    setErrorMessage(null);
    setDetectedCategory('通用商品');
    setStyleRecommendations([]);

    try {
      const result: MvpOcrSnapshot = await analyzeMvpImage(image, controller.signal);
      if (controller.signal.aborted) return;
      setItems(result.texts.map((value) => ({ id: `ocr-${nextIdRef.current++}`, value })));
      setDetectedCategory(result.detectedCategory);
      setStyleRecommendations(result.styleRecommendations);
      setPhase(result.status === 'unavailable' ? 'unavailable' : 'ready');
    } catch (error) {
      if ((error as { name?: string }).name === 'AbortError') return;
      setPhase('error');
      setErrorMessage(error instanceof Error ? error.message : String(error));
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  }, []);

  const reset = React.useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setPhase('idle');
    setItems([]);
    setErrorMessage(null);
    setDetectedCategory('通用商品');
    setStyleRecommendations([]);
  }, []);

  const updateText = React.useCallback((id: string, value: string) => {
    setItems((current) => current.map((item) => (item.id === id ? { ...item, value } : item)));
  }, []);

  const removeText = React.useCallback((id: string) => {
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);

  const addText = React.useCallback(() => {
    setItems((current) =>
      current.length >= 30 ? current : [...current, { id: `ocr-${nextIdRef.current++}`, value: '' }]
    );
    setPhase('ready');
  }, []);

  const texts = React.useMemo(() => items.map((item) => item.value), [items]);

  return {
    phase,
    items,
    texts,
    errorMessage,
    detectedCategory,
    styleRecommendations,
    analyze,
    reset,
    updateText,
    removeText,
    addText,
  };
}
