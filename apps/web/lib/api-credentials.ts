export const LINGKE_API_KEY_STORAGE_KEY = 'viskit:mvp:lingke-api-key';
export const MIMO_API_KEY_STORAGE_KEY = 'viskit:set:mimo-api-key';

export interface ApiCredentials {
  lingkeApiKey: string;
  mimoApiKey: string;
}

export function readApiCredentials(): ApiCredentials {
  if (typeof window === 'undefined') {
    return { lingkeApiKey: '', mimoApiKey: '' };
  }

  return {
    lingkeApiKey: window.localStorage.getItem(LINGKE_API_KEY_STORAGE_KEY) ?? '',
    mimoApiKey: window.localStorage.getItem(MIMO_API_KEY_STORAGE_KEY) ?? '',
  };
}

export function saveApiCredentials(credentials: ApiCredentials): void {
  const entries = [
    [LINGKE_API_KEY_STORAGE_KEY, credentials.lingkeApiKey],
    [MIMO_API_KEY_STORAGE_KEY, credentials.mimoApiKey],
  ] as const;

  for (const [key, value] of entries) {
    const trimmed = value.trim();
    if (trimmed) window.localStorage.setItem(key, trimmed);
    else window.localStorage.removeItem(key);
  }
}
