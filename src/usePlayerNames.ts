import { useEffect, useState } from 'react';
import { loadNamePolicy } from './playerNames';
import { runtimeConfig } from './runtimeConfig';
export function usePlayerNames(active = true) {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    if (!active) return;
    let current = true;
    void loadNamePolicy(runtimeConfig.apiBaseUrl).then(value => { if (current) setEnabled(value); });
    return () => { current = false; };
  }, [active]);
  return enabled;
}
