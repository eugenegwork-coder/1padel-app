declare const backend: {
  apiOrigin(value: string): string;
  previewOrigin(value?: string): string;
  previewLinkAllowed(url: string, origin: string): boolean;
  resolveBackend(options?: { apiBaseUrl?: string; platform?: string; webOrigin?: string; localScheduleProxy?: boolean; devicePreview?: boolean }): {
    apiBaseUrl: string; devicePreview: boolean; scheduleBaseUrl: string; sessionKey: string; googleAvailable: boolean;
  };
};
export = backend;

